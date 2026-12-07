"""What Windows does to a path name, in one place: the file manager, the media library, the archive extractor, Transform
and the generated Caddy config all have to refuse the same names, and copies of this knowledge drifted apart before.

Dependency-free on purpose: media/ and transform/ run in their own processes and import it next to their own modules.
"""
import re

# characters no Windows file name may hold: control characters, DEL, the reserved punctuation and both separators
BAD_CHARS = re.compile(r'[\x00-\x1f\x7f<>:"|?*\\/]')
# device names Windows opens whatever the folder or extension ("con.txt", "COM1 .log", "conin$"), superscript digits too
RESERVED = re.compile(r"(con|prn|aux|nul|conin\$|conout\$|clock\$|(com|lpt)[0-9¹²³])", re.I)


def bad_segment(p):
    """Why `p` cannot be one segment of a path on a Windows drive, or None. Win32 strips trailing dots and spaces
    ("a.png." opens "a.png"), reads a colon as a drive or an alternate data stream, and maps device names to devices,
    so each of these names another file than the one it spells."""
    if p in ("", ".", ".."):
        return "empty or dot segment"
    if BAD_CHARS.search(p):
        return "reserved characters in name"
    if p[-1] in ". ":
        return "trailing dot or space in name"
    if RESERVED.fullmatch(p.split(".", 1)[0].rstrip(" ")):
        return "reserved device name"
    return None


# The same aliases as they appear in a request path (Caddy hands the decoded path to the matchers): a backslash, a colon,
# a control character, a segment ending in a dot or space, or an 8.3 short name (PROGRA~1, CREDEN~1.TXT). Path rules
# compare the literal URL, while the file server opens whatever Windows resolves it to.
_C83 = r"[^/\\.~ ]"  # a character of an 8.3 short-name base
SHORT_NAME = "(?:%s)" % "|".join("%s{%d}~%s{1,%d}" % (_C83, i, _C83, 7 - i) for i in range(1, 7))
ALIAS_RX = r"[\\:\x00-\x1f]|[ .](?:[/\\]|$)|(?:^|[/\\])%s(?:\.[^/\\.]{1,3})?(?:[/\\]|$)" % SHORT_NAME
