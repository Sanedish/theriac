"""Where the throwaway test instances listen, shared by run_all.py and the suites it starts.

Every test port is a fixed default plus STRATA_TEST_OFFSET (0 when unset). Defaults keep the historical ports:
dashboard 127.0.0.1:8190, helpers 18180-18189, and the media suites' own servers in 18283-18424 and 2097-2098.
To run two harnesses side by side give the second one a different multiple of 1000, e.g. STRATA_TEST_OFFSET=1000.
"""
import os

OFFSET = int(os.environ.get("STRATA_TEST_OFFSET", "0"))
if OFFSET % 1000 or not 0 <= OFFSET <= 40000:
    raise SystemExit("STRATA_TEST_OFFSET must be a multiple of 1000 between 0 and 40000, not %r" % OFFSET)
PORT = 8190 + OFFSET
AUX = 18180 + OFFSET     # first of ten consecutive helper ports
HOSTPORT = "127.0.0.1:%d" % PORT
BASE = "http://" + HOSTPORT


def port(default):
    """A suite's fixed default port, moved by the offset."""
    return default + OFFSET


def aux(n):
    """Helper port n (0-9): 0 CDN, 1 feed, 3 transform, 4 media, 5 gate."""
    if not 0 <= n <= 9:
        raise ValueError(n)
    return AUX + n
