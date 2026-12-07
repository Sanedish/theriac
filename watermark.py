"""Optional subtle 'powered by THERIAC' public page watermark featuring Erik the mascot."""
import base64
import os

ROOT = os.path.dirname(os.path.abspath(__file__))
ERIK_PATH = os.path.join(ROOT, "static", "erik.webp")
GITHUB_URL = "https://github.com/Sanedish/corium"


def _load_erik_data_uri():
    try:
        with open(ERIK_PATH, "rb") as f:
            return "data:image/webp;base64," + base64.b64encode(f.read()).decode("ascii")
    except OSError:
        return "data:,"


ERIK_DATA_URI = _load_erik_data_uri()

WATERMARK_CSS = """
.cm-wm{position:fixed;left:12px;bottom:10px;z-index:2147483000;font:400 10.5px/1.35 ui-monospace,"SFMono-Regular",Consolas,monospace;color:rgba(255,255,255,.78);user-select:none;pointer-events:auto}
.cm-wm *{box-sizing:border-box}
.cm-wm-badge{display:inline-flex;align-items:center;gap:5px;padding:3px 8px 3px 5px;border-radius:999px;background:rgba(10,10,13,.42);border:1px solid rgba(255,255,255,.07);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);opacity:.32;transition:opacity .2s ease,background .2s ease,border-color .2s ease,transform .2s ease;cursor:help;color:rgba(255,255,255,.82);text-decoration:none}
.cm-wm:hover .cm-wm-badge,.cm-wm:focus-within .cm-wm-badge{opacity:.96;background:rgba(14,14,18,.92);border-color:rgba(255,255,255,.22)}
.cm-wm-erik{width:15px;height:18px;object-fit:contain;display:block;flex:none;filter:drop-shadow(0 1px 2px rgba(0,0,0,.45))}
.cm-wm-txt{font-size:9.5px;letter-spacing:.06em;white-space:nowrap;color:rgba(255,255,255,.72)}
.cm-wm-txt strong{font-weight:700;letter-spacing:.11em;color:#fff}
.cm-wm-pop{position:absolute;left:0;bottom:calc(100% + 8px);width:276px;padding:11px 12px;border-radius:10px;background:rgba(13,13,17,.96);border:1px solid rgba(255,255,255,.16);box-shadow:0 12px 32px rgba(0,0,0,.55);color:rgba(255,255,255,.86);opacity:0;visibility:hidden;transform:translateY(4px);transition:opacity .18s ease,transform .18s ease,visibility .18s;pointer-events:none;text-align:left;letter-spacing:normal;text-transform:none}
.cm-wm::after{content:"";position:absolute;left:0;right:0;bottom:100%;height:10px;pointer-events:auto}
.cm-wm:hover .cm-wm-pop,.cm-wm:focus-within .cm-wm-pop{opacity:1;visibility:visible;transform:translateY(0);pointer-events:auto}
.cm-wm-head{display:flex;align-items:center;gap:8px;margin-bottom:6px}
.cm-wm-head img{width:22px;height:26px;object-fit:contain;flex:none}
.cm-wm-title{font-weight:700;font-size:11px;color:#fff;letter-spacing:.03em;line-height:1.2}
.cm-wm-sub{font-size:9.5px;color:rgba(255,255,255,.52)}
.cm-wm-desc{margin:0 0 7px;font-size:10.5px;line-height:1.42;color:rgba(255,255,255,.78);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.cm-wm-how{margin:0 0 8px;padding:6px 8px;border-radius:6px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.08);font-size:9.8px;line-height:1.38;color:rgba(255,255,255,.72);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.cm-wm-how b{color:#fff;font-weight:600}
.cm-wm-link{display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:700;color:#ff5b61;text-decoration:none;letter-spacing:.03em}
.cm-wm-link:hover{text-decoration:underline;color:#ff8085}
@media print{.cm-wm{display:none!important}}
""".strip()


def html_snippet(inline_img=True, include_css=True, img_src="/erik.webp"):
    src = ERIK_DATA_URI if inline_img else img_src
    css_block = ("<style>%s</style>\n" % WATERMARK_CSS) if include_css else ""
    return (
        '%s<div class="cm-wm" id="theriacWatermark" tabindex="0" role="note" aria-label="Powered by Theriac">'
        '<span class="cm-wm-badge">'
        '<img class="cm-wm-erik" src="%s" width="15" height="18" alt="Erik">'
        '<span class="cm-wm-txt">powered by <strong>THERIAC</strong></span>'
        '</span>'
        '<div class="cm-wm-pop">'
        '<div class="cm-wm-head">'
        '<img src="%s" width="22" height="26" alt="Erik mascot">'
        '<div><div class="cm-wm-title">Theriac CDN</div><div class="cm-wm-sub">Self-hosted media &amp; edge origin</div></div>'
        '</div>'
        '<p class="cm-wm-desc">Theriac is a self-hosted CDN origin, GPU media optimizer, metadata scrubber, and edge control plane built around Caddy.</p>'
        '<div class="cm-wm-how"><b>Disable watermark:</b> Open <b>Settings &rsaquo; Branding</b> in the Theriac dashboard and toggle off <b>Public page watermark</b>.</div>'
        '<a class="cm-wm-link" href="%s" target="_blank" rel="noopener noreferrer">GitHub repository &rarr;</a>'
        '</div>'
        '</div>'
    ) % (css_block, src, src, GITHUB_URL)
