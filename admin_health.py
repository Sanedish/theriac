"""Local administration inventory. Baselines are change detectors, not release signatures."""
import argparse
import hashlib
import importlib.metadata
import json
import os
import re
import sys
import time
import urllib.request
from pathlib import Path

PACKAGES = (
    ("brotli", "Brotli compression"),
    ("zstandard", "Zstandard compression"),
    ("Pillow", "Image previews and conversion"),
    ("qrcode", "Authenticator QR codes"),
)
SCOPES = ("static", "media", "transform", "telemetry", "player", "gallery")
MAX_FILE = 32 * 1024 * 1024


def minimum_status(version, minimum):
    if not version:
        return "missing"
    if not minimum:
        return "unknown"
    actual = re.fullmatch(r"(\d+(?:\.\d+)*)(?:(a|b|rc|dev)\d*)?", version, re.IGNORECASE)
    if not actual:
        return "unknown"
    parts = lambda v: tuple(int(x) for x in v.split("."))
    a, b = parts(actual.group(1)), parts(minimum)
    length = max(len(a), len(b))
    a, b = a + (0,) * (length - len(a)), b + (0,) * (length - len(b))
    return "below minimum" if a < b or (a == b and actual.group(2)) else "meets minimum"


def packages():
    requirements = {}
    try:
        with open(Path(__file__).resolve().parent / "requirements.txt", encoding="utf-8") as f:
            for line in f:
                match = re.fullmatch(r"([A-Za-z0-9_-]+)>=(\d+(?:\.\d+)*)", line.strip())
                if match:
                    requirements[match.group(1).lower()] = match.group(2)
    except OSError:
        pass
    result = []
    for name, purpose in PACKAGES:
        minimum = requirements.get(name.lower())
        try:
            dist = importlib.metadata.distribution(name)
            version = dist.version
            location = str(dist.locate_file(""))
        except importlib.metadata.PackageNotFoundError:
            version, location = None, None
        result.append({"name": name, "purpose": purpose, "minimum": minimum,
                       "version": version, "location": location, "minimum_status": minimum_status(version, minimum),
                       "kind": "optional Python package",
                       "source": "https://pypi.org/project/%s/" % name})
    return result


def _files(root):
    root = Path(root)
    for p in sorted(root.glob("*.py")):
        yield p
    if (root / "requirements.txt").exists():
        yield root / "requirements.txt"
    for name in SCOPES:
        base = root / name
        if base.is_symlink():
            yield base
            continue
        if not base.is_dir():
            continue
        for current, dirs, files in os.walk(base, followlinks=False):
            skipped_links = [d for d in dirs if (Path(current) / d).is_symlink()
                             and not (name == "static" and d == "media")]
            for d in skipped_links:
                yield Path(current) / d
            dirs[:] = sorted(d for d in dirs if d != "__pycache__" and not (Path(current) / d).is_symlink()
                             and not (name == "static" and d == "media"))
            for filename in sorted(files):
                p = Path(current) / filename
                allowed = (".py",) if name in ("media", "transform", "telemetry") else (
                    ".html", ".js", ".css", ".svg", ".woff2", ".ico", ".png")
                if p.suffix.lower() not in allowed or p.name == "custom.css":
                    continue
                yield p


def snapshot(root):
    root = Path(root).resolve()
    entries, errors = {}, []
    for path in _files(root):
        rel = path.relative_to(root).as_posix()
        try:
            if path.is_symlink() or not path.is_file():
                errors.append({"path": rel, "reason": "not a regular file or is a symbolic link"})
                continue
            if path.stat().st_size > MAX_FILE:
                errors.append({"path": rel, "reason": "file exceeds 32 MiB scan limit"})
                continue
            h = hashlib.sha256()
            with path.open("rb") as f:
                for block in iter(lambda: f.read(1024 * 1024), b""):
                    h.update(block)
            entries[rel] = h.hexdigest()
        except OSError:
            errors.append({"path": rel, "reason": "could not read file"})
    return entries, errors


def create_baseline(root, output, version):
    entries, errors = snapshot(root)
    if errors or not entries:
        raise ValueError("Baseline was not created: scan had unreadable files or no files")
    payload = {"format": 1, "created": time.time(), "version": version, "files": entries}
    # Refuse replacement, including an existing symlink. A baseline is never a trusted release manifest.
    with open(output, "x", encoding="utf-8") as f:
        json.dump(payload, f, indent=2, sort_keys=True)
    return len(entries)


def integrity(root, baseline_path):
    try:
        if os.path.getsize(baseline_path) > 8 * 1024 * 1024:
            raise ValueError("baseline too large")
        with open(baseline_path, encoding="utf-8") as f:
            baseline = json.load(f)
        expected = baseline["files"]
        if baseline.get("format") != 1 or not isinstance(expected, dict) or len(expected) > 50000:
            raise ValueError("invalid baseline")
        if any(not isinstance(k, str) or len(k) > 1000 or not isinstance(v, str) or not re.fullmatch(r"[0-9a-f]{64}", v)
               for k, v in expected.items()):
            raise ValueError("invalid baseline entries")
    except FileNotFoundError:
        return {"status": "not configured", "changes": [], "errors": []}
    except (OSError, ValueError, KeyError, TypeError):
        return {"status": "baseline unreadable", "changes": [], "errors": []}
    actual, errors = snapshot(root)
    changes = ([{"path": p, "state": "missing", "expected": expected[p]} for p in sorted(expected.keys() - actual.keys())
                if p not in {e["path"] for e in errors}] +
               [{"path": p, "state": "changed", "expected": expected[p], "actual": actual[p]}
                for p in sorted(expected.keys() & actual.keys()) if expected[p] != actual[p]] +
               [{"path": p, "state": "new", "actual": actual[p]} for p in sorted(actual.keys() - expected.keys())])
    return {"status": "differences" if changes or errors else "matches baseline", "created": baseline.get("created"),
            "baseline_version": baseline.get("version"), "checked": len(actual), "changes": changes, "errors": errors}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError("Security service redirected the request; check was stopped")


def vulnerabilities(items):
    """Send only package names and versions to OSV. Missing packages have no query."""
    selected = [p for p in items if p.get("version")]
    if not selected:
        return {"checked": time.time(), "packages": [], "findings": []}
    queries = [{"package": {"name": p["name"], "ecosystem": "PyPI"}, "version": p["version"]} for p in selected]
    req = urllib.request.Request("https://api.osv.dev/v1/querybatch", data=json.dumps({"queries": queries}).encode(),
                                 headers={"Content-Type": "application/json", "User-Agent": "Theriac-security-check"})
    with urllib.request.build_opener(NoRedirect).open(req, timeout=20) as response:
        raw = response.read(2 * 1024 * 1024 + 1)
    if len(raw) > 2 * 1024 * 1024:
        raise ValueError("Security service response exceeded the size limit")
    results = json.loads(raw).get("results")
    if not isinstance(results, list) or len(results) != len(selected):
        raise ValueError("Security service returned an incomplete response")
    findings = []
    incomplete = []
    for package, result in zip(selected, results):
        if not isinstance(result, dict) or result.get("error") or not isinstance(result.get("vulns", []), list):
            raise ValueError("Security service returned an invalid response")
        if result.get("next_page_token"):
            incomplete.append(package["name"])
        for vuln in result.get("vulns", []):
            ident = vuln.get("id", "") if isinstance(vuln, dict) else ""
            if not isinstance(ident, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,120}", ident):
                raise ValueError("Security service returned an invalid advisory identifier")
            findings.append({"package": package["name"], "version": package["version"], "id": ident,
                             "url": "https://osv.dev/vulnerability/" + ident})
    return {"checked": time.time(), "packages": [{"name": p["name"], "version": p["version"]} for p in selected],
            "findings": findings, "incomplete": incomplete}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Create an unauthenticated local file-change baseline")
    parser.add_argument("--create-baseline", required=True, metavar="PATH")
    args = parser.parse_args()
    import core
    count = create_baseline(core.ROOT, args.create_baseline, core.VERSION)
    print("Saved %d hashes to %s. This is a local baseline, not proof of an official release." % (count, args.create_baseline))
