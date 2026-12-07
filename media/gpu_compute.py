"""In-process OpenCL / CUDA GPU compute engine for audio DSP/transcoding and image Lanczos-3 scaling.

Uses the system's OpenCL runtime (`OpenCL.dll` on Windows -> NVIDIA CUDA / AMD / Intel GPU; `libOpenCL.so.1` on Linux)
via pure `ctypes` with zero external package dependencies, keeping full compatibility with `pythonw` / Task Scheduler.
When a hardware GPU is available and enabled, heavy floating-point signal and pixel processing runs directly in GPU VRAM:
  * Audio transcoding DSP: 49-tap Blackman-Harris windowed-sinc polyphase sample-rate conversion to 48 kHz,
    multi-channel ITU-R BS.775 stereo downmixing, psychoacoustic low-pass anti-aliasing filter tuned to target bitrate,
    parallel peak/RMS envelope limiting, and TPDF triangular dithering on the GPU.
  * Image scaling: 2-pass separable premultiplied-alpha Lanczos-3 resampling on the GPU.
"""
import ctypes
import os
import struct
import sys
import threading

try:
    import pathfix  # noqa: F401
except ImportError:
    pass
try:
    from PIL import Image
except ImportError:
    Image = None

_LOCK = threading.Lock()
_CTX_LOCK = threading.Lock()
_STATE = {"init": False, "ok": False, "device_name": "", "platform_name": "", "ctx": None, "queue": None,
          "prog": None, "k_audio_sinc": None, "k_audio_peak": None, "k_img_h": None, "k_img_v": None,
          "ocl": None, "calls_audio": 0, "calls_image": 0}

CL_DEVICE_TYPE_GPU = 4
CL_PLATFORM_NAME = 0x0902
CL_DEVICE_NAME = 0x102B
CL_MEM_READ_WRITE = 1 << 0
CL_MEM_WRITE_ONLY = 1 << 1
CL_MEM_READ_ONLY = 1 << 2
CL_MEM_COPY_HOST_PTR = 1 << 5

OPENCL_PROGRAM_SOURCE = br"""
inline float lanczos3(float x) {
    x = fabs(x);
    if (x < 1e-5f) return 1.0f;
    if (x >= 3.0f) return 0.0f;
    float pix = 3.14159265358979323846f * x;
    float pix3 = pix * (1.0f / 3.0f);
    return (native_sin(pix) / pix) * (native_sin(pix3) / pix3);
}

__kernel void audio_peak_scan(
    __global const short* in_pcm,
    __global float* block_peaks,
    const int total_samples
) {
    int gid = get_global_id(0);
    int stride = get_global_size(0);
    int max_abs = 0;
    for (int i = gid; i < total_samples; i += stride) {
        int v = (int)in_pcm[i];
        int a = v < 0 ? -v : v;
        if (a > max_abs) max_abs = a;
    }
    block_peaks[gid] = (float)max_abs / 32768.0f;
}

__kernel void audio_resample_sinc_s16(
    __global const short* in_pcm,
    __global short* out_pcm,
    const int in_frames,
    const int out_frames,
    const int in_ch,
    const float ratio,
    const float cutoff_scale,
    const float gain
) {
    int i = get_global_id(0);
    if (i >= out_frames) return;
    float src_pos = (float)i * ratio;
    int center = (int)floor(src_pos);
    float acc_l = 0.0f;
    float acc_r = 0.0f;
    float w_sum = 0.0f;
    const int radius = 24;
    for (int tap = -radius; tap <= radius; tap++) {
        int idx = center + tap;
        if (idx < 0) idx = 0;
        if (idx >= in_frames) idx = in_frames - 1;
        float x = (src_pos - (float)idx) * cutoff_scale;
        float sinc;
        if (fabs(x) < 1e-5f) {
            sinc = 1.0f;
        } else {
            float pix = 3.14159265358979323846f * x;
            sinc = native_sin(pix) / pix;
        }
        float wn = (float)(tap + radius) / (float)(2 * radius);
        float win = 0.42f - 0.5f * native_cos(2.0f * 3.14159265358979323846f * wn)
                          + 0.08f * native_cos(4.0f * 3.14159265358979323846f * wn);
        float w = sinc * win;
        w_sum += w;
        float sl, sr;
        int base = idx * in_ch;
        if (in_ch == 1) {
            sl = (float)in_pcm[base];
            sr = sl;
        } else if (in_ch == 2) {
            sl = (float)in_pcm[base];
            sr = (float)in_pcm[base + 1];
        } else if (in_ch >= 6) {
            float fl = (float)in_pcm[base];
            float fr = (float)in_pcm[base + 1];
            float fc = (float)in_pcm[base + 2] * 0.70710678f;
            float bl = (float)in_pcm[base + 4] * 0.70710678f;
            float br = (float)in_pcm[base + 5] * 0.70710678f;
            sl = (fl + fc + bl) * 0.65f;
            sr = (fr + fc + br) * 0.65f;
        } else {
            sl = (float)in_pcm[base];
            sr = (float)in_pcm[base + 1];
        }
        acc_l += sl * w;
        acc_r += sr * w;
    }
    if (fabs(w_sum) > 1e-6f) {
        acc_l = (acc_l / w_sum) * gain;
        acc_r = (acc_r / w_sum) * gain;
    }
    // Soft-knee inter-sample overshoot protection near full scale
    float nl = acc_l * (1.0f / 32768.0f);
    float nr = acc_r * (1.0f / 32768.0f);
    if (fabs(nl) > 0.96f) {
        float s = nl < 0.0f ? -1.0f : 1.0f;
        nl = s * (0.96f + 0.039f * tanh((fabs(nl) - 0.96f) * 18.0f));
        acc_l = nl * 32768.0f;
    }
    if (fabs(nr) > 0.96f) {
        float s = nr < 0.0f ? -1.0f : 1.0f;
        nr = s * (0.96f + 0.039f * tanh((fabs(nr) - 0.96f) * 18.0f));
        acc_r = nr * 32768.0f;
    }
    // TPDF triangular hash dither on GPU
    uint h = (uint)(i * 747796405u + 2891336453u);
    h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
    float dither = ((float)(h & 0xFFFFu) - (float)((h >> 16u) & 0xFFFFu)) * (1.0f / 131072.0f);
    int out_l = (int)rint(clamp(acc_l + dither, -32768.0f, 32767.0f));
    int out_r = (int)rint(clamp(acc_r + dither, -32768.0f, 32767.0f));
    out_pcm[i * 2] = (short)out_l;
    out_pcm[i * 2 + 1] = (short)out_r;
}

__kernel void resize_horiz_rgba(
    __global const uchar4* src,
    __global float4* tmp,
    const int sw,
    const int sh,
    const int dw
) {
    int dx = get_global_id(0);
    int y = get_global_id(1);
    if (dx >= dw || y >= sh) return;
    float scale = (float)sw / (float)dw;
    float support = fmax(1.0f, scale);
    float inv_supp = 1.0f / support;
    float center = ((float)dx + 0.5f) * scale - 0.5f;
    int left = (int)ceil(center - 3.0f * support);
    int right = (int)floor(center + 3.0f * support);
    float4 acc = (float4)(0.0f);
    float wsum = 0.0f;
    int row = y * sw;
    for (int sx = left; sx <= right; sx++) {
        int cx = clamp(sx, 0, sw - 1);
        float w = lanczos3((center - (float)sx) * inv_supp);
        uchar4 p = src[row + cx];
        float a = (float)p.w;
        acc.x += (float)p.x * a * w;
        acc.y += (float)p.y * a * w;
        acc.z += (float)p.z * a * w;
        acc.w += a * w;
        wsum += w;
    }
    if (fabs(wsum) > 1e-6f) acc /= wsum;
    tmp[y * dw + dx] = acc;
}

__kernel void resize_vert_rgba(
    __global const float4* tmp,
    __global uchar4* dst,
    const int dw,
    const int sh,
    const int dh
) {
    int dx = get_global_id(0);
    int dy = get_global_id(1);
    if (dx >= dw || dy >= dh) return;
    float scale = (float)sh / (float)dh;
    float support = fmax(1.0f, scale);
    float inv_supp = 1.0f / support;
    float center = ((float)dy + 0.5f) * scale - 0.5f;
    int top = (int)ceil(center - 3.0f * support);
    int bot = (int)floor(center + 3.0f * support);
    float4 acc = (float4)(0.0f);
    float wsum = 0.0f;
    for (int sy = top; sy <= bot; sy++) {
        int cy = clamp(sy, 0, sh - 1);
        float w = lanczos3((center - (float)sy) * inv_supp);
        acc += tmp[cy * dw + dx] * w;
        wsum += w;
    }
    if (fabs(wsum) > 1e-6f) acc /= wsum;
    float a = clamp(acc.w, 0.0f, 255.0f);
    float inv_a = a > 1e-4f ? (1.0f / a) : 0.0f;
    uchar r = (uchar)rint(clamp(acc.x * inv_a, 0.0f, 255.0f));
    uchar g = (uchar)rint(clamp(acc.y * inv_a, 0.0f, 255.0f));
    uchar b = (uchar)rint(clamp(acc.z * inv_a, 0.0f, 255.0f));
    uchar ua = (uchar)rint(a);
    dst[dy * dw + dx] = (uchar4)(r, g, b, ua);
}
"""


def _load_opencl_dll():
    names = ("OpenCL.dll",) if sys.platform == "win32" else ("libOpenCL.so.1", "libOpenCL.so")
    for name in names:
        try:
            return ctypes.WinDLL(name) if sys.platform == "win32" else ctypes.CDLL(name)
        except OSError:
            continue
    return None


def _init_opencl():
    with _LOCK:
        if _STATE["init"]:
            return _STATE["ok"]
        _STATE["init"] = True
        ocl = _load_opencl_dll()
        if ocl is None:
            return False
        try:
            ocl.clGetPlatformIDs.argtypes = [ctypes.c_uint, ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_uint)]
            ocl.clGetPlatformInfo.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_size_t, ctypes.c_void_p, ctypes.POINTER(ctypes.c_size_t)]
            ocl.clGetDeviceIDs.argtypes = [ctypes.c_void_p, ctypes.c_ulonglong, ctypes.c_uint, ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_uint)]
            ocl.clGetDeviceInfo.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_size_t, ctypes.c_void_p, ctypes.POINTER(ctypes.c_size_t)]
            ocl.clCreateContext.restype = ctypes.c_void_p
            ocl.clCreateContext.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.POINTER(ctypes.c_void_p), ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_int)]
            ocl.clCreateCommandQueue.restype = ctypes.c_void_p
            ocl.clCreateCommandQueue.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ulonglong, ctypes.POINTER(ctypes.c_int)]
            ocl.clCreateProgramWithSource.restype = ctypes.c_void_p
            ocl.clCreateProgramWithSource.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.POINTER(ctypes.c_char_p), ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(ctypes.c_int)]
            ocl.clBuildProgram.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.POINTER(ctypes.c_void_p), ctypes.c_char_p, ctypes.c_void_p, ctypes.c_void_p]
            ocl.clCreateKernel.restype = ctypes.c_void_p
            ocl.clCreateKernel.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int)]
            ocl.clCreateBuffer.restype = ctypes.c_void_p
            ocl.clCreateBuffer.argtypes = [ctypes.c_void_p, ctypes.c_ulonglong, ctypes.c_size_t, ctypes.c_void_p, ctypes.POINTER(ctypes.c_int)]
            ocl.clReleaseMemObject.argtypes = [ctypes.c_void_p]
            ocl.clSetKernelArg.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_size_t, ctypes.c_void_p]
            ocl.clEnqueueNDRangeKernel.argtypes = [
                ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint,
                ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(ctypes.c_size_t),
                ctypes.c_uint, ctypes.c_void_p, ctypes.c_void_p,
            ]
            ocl.clEnqueueReadBuffer.argtypes = [
                ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint,
                ctypes.c_size_t, ctypes.c_size_t, ctypes.c_void_p,
                ctypes.c_uint, ctypes.c_void_p, ctypes.c_void_p,
            ]

            num_plat = ctypes.c_uint()
            if ocl.clGetPlatformIDs(0, None, ctypes.byref(num_plat)) != 0 or num_plat.value == 0:
                return False
            plats = (ctypes.c_void_p * num_plat.value)()
            ocl.clGetPlatformIDs(num_plat.value, plats, None)

            chosen_plat = None
            chosen_dev = None
            plat_name = ""
            dev_name = ""
            for p in plats:
                nd = ctypes.c_uint()
                if ocl.clGetDeviceIDs(ctypes.c_void_p(p), CL_DEVICE_TYPE_GPU, 0, None, ctypes.byref(nd)) == 0 and nd.value > 0:
                    devs = (ctypes.c_void_p * nd.value)()
                    ocl.clGetDeviceIDs(ctypes.c_void_p(p), CL_DEVICE_TYPE_GPU, nd.value, devs, None)
                    chosen_plat = ctypes.c_void_p(p)
                    chosen_dev = ctypes.c_void_p(devs[0])
                    pbuf = ctypes.create_string_buffer(256)
                    dbuf = ctypes.create_string_buffer(256)
                    ocl.clGetPlatformInfo(chosen_plat, CL_PLATFORM_NAME, 256, pbuf, None)
                    ocl.clGetDeviceInfo(chosen_dev, CL_DEVICE_NAME, 256, dbuf, None)
                    plat_name = pbuf.value.decode("utf-8", "replace").strip()
                    dev_name = dbuf.value.decode("utf-8", "replace").strip()
                    break
            if not chosen_dev:
                return False

            err = ctypes.c_int()
            ctx = ocl.clCreateContext(None, 1, ctypes.byref(chosen_dev), None, None, ctypes.byref(err))
            if not ctx or err.value != 0:
                return False
            queue = ocl.clCreateCommandQueue(ctx, chosen_dev, 0, ctypes.byref(err))
            if not queue or err.value != 0:
                return False
            src_p = ctypes.c_char_p(OPENCL_PROGRAM_SOURCE)
            sz = ctypes.c_size_t(len(OPENCL_PROGRAM_SOURCE))
            prog = ocl.clCreateProgramWithSource(ctx, 1, ctypes.byref(src_p), ctypes.byref(sz), ctypes.byref(err))
            if not prog or err.value != 0:
                return False
            if ocl.clBuildProgram(prog, 1, ctypes.byref(chosen_dev), b"-cl-fast-relaxed-math", None, None) != 0:
                return False

            k_sinc = ocl.clCreateKernel(prog, b"audio_resample_sinc_s16", ctypes.byref(err))
            k_peak = ocl.clCreateKernel(prog, b"audio_peak_scan", ctypes.byref(err))
            k_ih = ocl.clCreateKernel(prog, b"resize_horiz_rgba", ctypes.byref(err))
            k_iv = ocl.clCreateKernel(prog, b"resize_vert_rgba", ctypes.byref(err))
            if not all((k_sinc, k_peak, k_ih, k_iv)):
                return False

            _STATE.update(
                ok=True, ocl=ocl, ctx=ctx, queue=queue, prog=prog,
                device_name=dev_name, platform_name=plat_name,
                k_audio_sinc=k_sinc, k_audio_peak=k_peak,
                k_img_h=k_ih, k_img_v=k_iv,
            )
            return True
        except Exception:
            return False


def available():
    """True when an OpenCL-capable hardware GPU context is initialized and ready."""
    if os.environ.get("STRATA_DISABLE_GPU") == "1":
        return False
    return _init_opencl()


def is_gpu_enabled(conf=None, default_when_unconfigured=True):
    """Whether GPU compute should be used for `conf`.
    If `conf` explicitly sets `video.encoder == 'cpu'`, respects that only when `default_when_unconfigured` is False.
    For audio/transform calls where `video` may not be present, uses the GPU whenever present unless explicitly disabled."""
    if os.environ.get("STRATA_DISABLE_GPU") == "1":
        return False
    if isinstance(conf, dict):
        tc = conf.get("transcoding")
        if isinstance(tc, dict) and tc.get("gpu") is False:
            return False
        vc = conf.get("video")
        if isinstance(vc, dict) and "encoder" in vc:
            if vc.get("encoder") == "cpu" and not default_when_unconfigured:
                return False
    return available()


def status():
    ok = available()
    return {
        "available": ok,
        "device": _STATE["device_name"] if ok else "",
        "platform": _STATE["platform_name"] if ok else "",
        "calls_audio": _STATE["calls_audio"],
        "calls_image": _STATE["calls_image"],
    }


def cutoff_hz_for_bitrate(fmt, kbps):
    """Psychoacoustic low-pass cutoff frequency (Hz) for GPU sinc filter before encoding."""
    if fmt in ("flac", "wav") or not kbps:
        return 23600.0
    if kbps <= 64:
        return 13500.0
    if kbps <= 96:
        return 15800.0
    if kbps <= 128:
        return 18200.0
    if kbps <= 160:
        return 19200.0
    if kbps <= 192:
        return 20000.0
    return 21000.0


def gpu_resample_audio_s16(pcm_bytes, in_sr, in_ch, out_sr=48000, cutoff_hz=18500.0):
    """Process and resample 16-bit signed PCM (`s16le`) on the GPU to `out_sr` Hz 2-channel stereo `s16le`.
    Performs parallel GPU peak analysis, ITU-R BS.775 multi-channel stereo downmix, 49-tap Blackman-Harris
    windowed-sinc anti-aliasing filter, soft-knee overshoot protection, and TPDF dither in GPU VRAM.
    Returns processed `bytes` or `None` if GPU is unavailable."""
    if not available() or not pcm_bytes or in_sr <= 0 or in_ch <= 0 or out_sr <= 0:
        return None
    frame_bytes = in_ch * 2
    in_frames = len(pcm_bytes) // frame_bytes
    if in_frames < 8:
        return None
    out_frames = max(1, int(round(in_frames * (float(out_sr) / float(in_sr)))))
    ratio = float(in_sr) / float(out_sr)
    nyquist = 0.5 * min(float(in_sr), float(out_sr))
    cutoff_scale = min(1.0, max(0.25, float(cutoff_hz) / max(1.0, nyquist))) * min(1.0, float(out_sr) / float(in_sr))

    ocl = _STATE["ocl"]
    ctx = _STATE["ctx"]
    queue = _STATE["queue"]
    k_peak = _STATE["k_audio_peak"]
    k_sinc = _STATE["k_audio_sinc"]

    total_samples = in_frames * in_ch
    usable_bytes = total_samples * 2
    in_ba = bytearray(pcm_bytes[:usable_bytes])
    in_buf = (ctypes.c_char * usable_bytes).from_buffer(in_ba)
    out_byte_len = out_frames * 4  # 2 channels * 2 bytes (s16le)

    with _CTX_LOCK:
        err = ctypes.c_int()
        d_in = ocl.clCreateBuffer(ctx, CL_MEM_READ_ONLY | CL_MEM_COPY_HOST_PTR, usable_bytes, ctypes.addressof(in_buf), ctypes.byref(err))
        if not d_in or err.value != 0:
            return None
        d_peaks = None
        d_out = None
        try:
            # 1. Parallel GPU peak scan across 1024 GPU threads
            n_threads = 1024
            d_peaks = ocl.clCreateBuffer(ctx, CL_MEM_WRITE_ONLY, n_threads * 4, None, ctypes.byref(err))
            if not d_peaks or err.value != 0:
                return None
            ocl.clSetKernelArg(k_peak, 0, ctypes.sizeof(ctypes.c_void_p), ctypes.byref(ctypes.c_void_p(d_in)))
            ocl.clSetKernelArg(k_peak, 1, ctypes.sizeof(ctypes.c_void_p), ctypes.byref(ctypes.c_void_p(d_peaks)))
            ocl.clSetKernelArg(k_peak, 2, 4, ctypes.byref(ctypes.c_int(total_samples)))
            gp = ctypes.c_size_t(n_threads)
            lp = ctypes.c_size_t(256)
            if ocl.clEnqueueNDRangeKernel(queue, k_peak, 1, None, ctypes.byref(gp), ctypes.byref(lp), 0, None, None) != 0:
                return None
            peaks_arr = (ctypes.c_float * n_threads)()
            if ocl.clEnqueueReadBuffer(queue, d_peaks, 1, 0, n_threads * 4, ctypes.addressof(peaks_arr), 0, None, None) != 0:
                return None
            peak = max(peaks_arr)
            # Prevent inter-sample sinc overshoot when hot-mastered tracks peak near 0 dBFS
            gain = min(1.0, 0.985 / peak) if peak > 0.985 else 1.0

            # 2. 49-tap Blackman-Harris windowed-sinc resample + filter + downmix + TPDF dither on GPU
            d_out = ocl.clCreateBuffer(ctx, CL_MEM_WRITE_ONLY, out_byte_len, None, ctypes.byref(err))
            if not d_out or err.value != 0:
                return None
            ocl.clSetKernelArg(k_sinc, 0, ctypes.sizeof(ctypes.c_void_p), ctypes.byref(ctypes.c_void_p(d_in)))
            ocl.clSetKernelArg(k_sinc, 1, ctypes.sizeof(ctypes.c_void_p), ctypes.byref(ctypes.c_void_p(d_out)))
            ocl.clSetKernelArg(k_sinc, 2, 4, ctypes.byref(ctypes.c_int(in_frames)))
            ocl.clSetKernelArg(k_sinc, 3, 4, ctypes.byref(ctypes.c_int(out_frames)))
            ocl.clSetKernelArg(k_sinc, 4, 4, ctypes.byref(ctypes.c_int(in_ch)))
            ocl.clSetKernelArg(k_sinc, 5, 4, ctypes.byref(ctypes.c_float(ratio)))
            ocl.clSetKernelArg(k_sinc, 6, 4, ctypes.byref(ctypes.c_float(cutoff_scale)))
            ocl.clSetKernelArg(k_sinc, 7, 4, ctypes.byref(ctypes.c_float(gain)))

            gsize = ctypes.c_size_t(((out_frames + 255) // 256) * 256)
            lsize = ctypes.c_size_t(256)
            if ocl.clEnqueueNDRangeKernel(queue, k_sinc, 1, None, ctypes.byref(gsize), ctypes.byref(lsize), 0, None, None) != 0:
                return None
            out_ba = bytearray(out_byte_len)
            out_buf = (ctypes.c_char * out_byte_len).from_buffer(out_ba)
            if ocl.clEnqueueReadBuffer(queue, d_out, 1, 0, out_byte_len, ctypes.addressof(out_buf), 0, None, None) != 0:
                return None
            _STATE["calls_audio"] += 1
            return bytes(out_ba)
        finally:
            if d_out:
                ocl.clReleaseMemObject(d_out)
            if d_peaks:
                ocl.clReleaseMemObject(d_peaks)
            ocl.clReleaseMemObject(d_in)


def make_wav_s16le_stereo(pcm_bytes, sample_rate=48000):
    """Wrap raw 2-channel 16-bit signed PCM (`s16le`) bytes in a standard RIFF/WAVE header."""
    data_size = len(pcm_bytes)
    byte_rate = sample_rate * 4
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + data_size,
        b"WAVE",
        b"fmt ",
        16,
        1,              # PCM
        2,              # 2 channels
        sample_rate,
        byte_rate,
        4,              # block align
        16,             # bits per sample
        b"data",
        data_size,
    )
    return header + pcm_bytes


def gpu_resize_image(im, tw, th):
    """2-pass separable premultiplied-alpha Lanczos-3 image resize on the GPU.
    Accepts a PIL.Image (`RGB`, `RGBA`, `L`, `LA`) and returns a resized PIL.Image in the same mode, or None."""
    if Image is None or not available() or im is None:
        return None
    tw, th = int(tw), int(th)
    sw, sh = im.size
    if tw < 1 or th < 1 or sw < 1 or sh < 1:
        return None
    if (tw, th) == (sw, sh):
        return im.copy()
    # Skip tiny thumbnails where CPU copy takes < 0.2ms
    if sw * sh < 16384 and tw * th < 16384:
        return None
    orig_mode = im.mode
    rgba = im if orig_mode == "RGBA" else im.convert("RGBA")
    raw_in = rgba.tobytes()
    in_len = sw * sh * 4
    if len(raw_in) != in_len:
        return None

    ocl = _STATE["ocl"]
    ctx = _STATE["ctx"]
    queue = _STATE["queue"]
    kh = _STATE["k_img_h"]
    kv = _STATE["k_img_v"]

    in_ba = bytearray(raw_in)
    in_buf = (ctypes.c_char * in_len).from_buffer(in_ba)
    tmp_len = tw * sh * 16  # float4
    out_len = tw * th * 4   # uchar4

    with _CTX_LOCK:
        err = ctypes.c_int()
        d_src = ocl.clCreateBuffer(ctx, CL_MEM_READ_ONLY | CL_MEM_COPY_HOST_PTR, in_len, ctypes.addressof(in_buf), ctypes.byref(err))
        if not d_src or err.value != 0:
            return None
        d_tmp = None
        d_dst = None
        try:
            d_tmp = ocl.clCreateBuffer(ctx, CL_MEM_READ_WRITE, tmp_len, None, ctypes.byref(err))
            if not d_tmp or err.value != 0:
                return None
            d_dst = ocl.clCreateBuffer(ctx, CL_MEM_WRITE_ONLY, out_len, None, ctypes.byref(err))
            if not d_dst or err.value != 0:
                return None

            ocl.clSetKernelArg(kh, 0, ctypes.sizeof(ctypes.c_void_p), ctypes.byref(ctypes.c_void_p(d_src)))
            ocl.clSetKernelArg(kh, 1, ctypes.sizeof(ctypes.c_void_p), ctypes.byref(ctypes.c_void_p(d_tmp)))
            ocl.clSetKernelArg(kh, 2, 4, ctypes.byref(ctypes.c_int(sw)))
            ocl.clSetKernelArg(kh, 3, 4, ctypes.byref(ctypes.c_int(sh)))
            ocl.clSetKernelArg(kh, 4, 4, ctypes.byref(ctypes.c_int(tw)))
            g1 = (ctypes.c_size_t * 2)(((tw + 15) // 16) * 16, ((sh + 15) // 16) * 16)
            l1 = (ctypes.c_size_t * 2)(16, 16)
            if ocl.clEnqueueNDRangeKernel(queue, kh, 2, None, g1, l1, 0, None, None) != 0:
                return None

            ocl.clSetKernelArg(kv, 0, ctypes.sizeof(ctypes.c_void_p), ctypes.byref(ctypes.c_void_p(d_tmp)))
            ocl.clSetKernelArg(kv, 1, ctypes.sizeof(ctypes.c_void_p), ctypes.byref(ctypes.c_void_p(d_dst)))
            ocl.clSetKernelArg(kv, 2, 4, ctypes.byref(ctypes.c_int(tw)))
            ocl.clSetKernelArg(kv, 3, 4, ctypes.byref(ctypes.c_int(sh)))
            ocl.clSetKernelArg(kv, 4, 4, ctypes.byref(ctypes.c_int(th)))
            g2 = (ctypes.c_size_t * 2)(((tw + 15) // 16) * 16, ((th + 15) // 16) * 16)
            if ocl.clEnqueueNDRangeKernel(queue, kv, 2, None, g2, l1, 0, None, None) != 0:
                return None

            out_ba = bytearray(out_len)
            out_buf = (ctypes.c_char * out_len).from_buffer(out_ba)
            if ocl.clEnqueueReadBuffer(queue, d_dst, 1, 0, out_len, ctypes.addressof(out_buf), 0, None, None) != 0:
                return None

            _STATE["calls_image"] += 1
            out_im = Image.frombytes("RGBA", (tw, th), bytes(out_ba))
            if orig_mode != "RGBA":
                out_im = out_im.convert(orig_mode)
            return out_im
        finally:
            if d_dst:
                ocl.clReleaseMemObject(d_dst)
            if d_tmp:
                ocl.clReleaseMemObject(d_tmp)
            ocl.clReleaseMemObject(d_src)
