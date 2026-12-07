# Theriac Pulse

Theriac Pulse is Theriac's opt-in usage reporting. With the owner's consent, an instance sends one aggregate report a
day to a collector run by the Theriac developer: which versions and platforms are in use, which features are switched
on, and how much storage and traffic installations handle. Work then goes where installations actually are.

> [!IMPORTANT]
> Theriac Pulse is **off** until the owner of an instance opts in. Nothing is sent before that, and `DO_NOT_TRACK=1`
> or `THERIAC_NO_USAGE=1` in the service's environment keeps it off regardless of the setting. The existing
> `CORIUM_NO_USAGE=1` remains supported.

The client is [`usage.py`](../usage.py). Existing installations keep their consent setting and collector endpoint.

> [!NOTE]
> Theriac Pulse is not **Theriac Telemetry**. Theriac Telemetry is the optional public statistics page an instance can
> publish about its own traffic ([telemetry/site/README.md](../telemetry/site/README.md)); it sends nothing to the
> Theriac developers.

- [How it fits together](#how-it-fits-together)
- [Consent](#consent)
- [What a report contains](#what-a-report-contains)
- [What a report never contains](#what-a-report-never-contains)
- [When and how it is sent](#when-and-how-it-is-sent)
- [Inspecting, disabling and deleting](#inspecting-disabling-and-deleting)
- [The collector](#the-collector)
- [What you can and cannot verify](#what-you-can-and-cannot-verify)

## How it fits together

```mermaid
flowchart LR
    DB[("Instance database<br/>rollups, file index, metrics")] --> B["usage.py build()"]
    B -->|"once a day, HTTPS POST (JSON)"| COL["Collector<br/>POST /v1/report"]
    B -->|on request| P["Preview in the dashboard<br/>or usage.py --show"]
    O[Owner] -->|Delete submitted statistics| D["POST /v1/delete<br/>with the installation's key"]
    D --> COL
```

`usage.py` builds the report from data the instance already keeps for its own dashboard: hourly traffic rollups, the
file index and host metrics. It reads no log lines and no request rows. The report is assembled in one function,
`build()`, and the preview in the dashboard shows the output of that same function, so what you inspect is what is
sent.

## Consent

- **Installer:** `setup.py` asks once. Pressing Enter answers no.
- **Dashboard:** on an instance installed or upgraded without an answer, the owner sees a prompt after signing in,
  with **Share statistics**, **Don't share** and a full preview of the report. Closing the prompt leaves Theriac Pulse
  off and asks again on the next visit.
- **Owner only:** only the owner account can see or change the setting, under **Health › System › Theriac Pulse**.
  Administrators cannot, whatever their permissions.
- **Environment:** `DO_NOT_TRACK=1` ([consoledonottrack.com](https://consoledonottrack.com)) or `THERIAC_NO_USAGE=1`
  in the environment of the Theriac process turns it off; the dashboard then shows which variable is set and disables
  the opt-in button. `CORIUM_NO_USAGE=1` has the same effect.

Opting in creates a random 128-bit installation ID and a separate random deletion key. Neither is derived from the
machine, the site or anything else. The key is stored with the other secrets in `data/.env` (`STRATA_USAGE_KEY`).

## What a report contains

Every value is a number, a boolean, `null` or one of a fixed set of words. Large totals are rounded to three
significant digits (12 345 becomes 12 300); hardware sizes and installation age are reported in buckets.

| Field | Example | Meaning |
| --- | --- | --- |
| `schema` | `1` | Report format version |
| `id` | `9d5f…cc25` | Random installation ID, created at opt-in |
| `key` | | Random deletion key. Sent with every report, never shown in the preview. The collector stores only its SHA-256 |
| `corium.version` | `0.6.0` | Theriac version |
| `corium.python` | `3.12` | Python major.minor |
| `corium.days_installed` | `30` | Installation age, bucketed: 1, 7, 30, 90, 180, 365, 730, more |
| `machine.family` | `Windows` | Windows, Linux, Darwin, FreeBSD or other |
| `machine.release` | `11` | Windows 10 or 11, otherwise the kernel's major.minor (`6.8`). No build numbers or distribution names |
| `machine.arch` | `x86_64` | x86_64, arm64, x86 or other |
| `machine.cpu_threads` | `8` | Logical CPUs, bucketed: 1, 2, 4, 8, 12, 16, 24, 32, 64, 128, more |
| `machine.ram_gb` | `16` | RAM, bucketed: 1, 2, 4, 8, 16, 32, 64, 128, 256, more |
| `resources_24h.cpu_pct`, `.mem_pct`, `.caddy_cpu_pct` | `{"avg": 4.8, "p95": 11.3}` | Host CPU and memory load and Caddy's CPU over the last 24 hours |
| `features.media`, `.compression`, `.autoban`, `.bot_challenge`, `.cloudflare_api`, `.tunnel`, `.public_stats_page`, `.alerts`, `.two_factor` | `true` | Whether each part is switched on. Never its settings |
| `features.video_encoder` | `nvenc` | cpu, nvenc, qsv, amf, auto or other |
| `features.public_hosts`, `.drives`, `.rules`, `.share_links` | `3`, `{"files": 2, "proxy": 1}` | Counts of public hostnames, enabled drives per kind, custom rules and share links |
| `features.accounts` | `5` | Enabled accounts, bucketed: 1, 2, 5, 10, 25, 50, 100, 1000, more |
| `storage.files`, `.bytes`, `.avg_file_bytes` | `3540`, `10200000000` | Files the instance serves: count, total and average size |
| `storage.categories` | `{"image": {"files": 2890, "bytes": 7300000000}}` | The same per file type: image, video, audio, 3d, web, text, font, archive, document, other |
| `storage.sizes` | `{"<100KB": 2460}` | Files per size class: <100 KB, <1 MB, <10 MB, <100 MB, <1 GB, ≥1 GB |
| `traffic_24h.requests`, `.bytes`, `.visitors` | `2520`, `164000000`, `55` | Requests, bytes served and estimated distinct visitors (HyperLogLog) over 24 hours |
| `traffic_24h.errors_4xx`, `.errors_5xx`, `.bot_requests`, `.probe_requests` | `19` | Client errors, server errors, bot requests and vulnerability probes |
| `traffic_24h.compression_saved_bytes`, `.compressed_responses` | `2950000` | What precompression saved |
| `traffic_24h.categories`, `.status` | `{"image": {"requests": 31}}`, `{"2xx": 2490}` | Requests and bytes per file type (plus `pages`); responses per status class |
| `traffic_24h.latency_ms` | `{"p50": 0.9, "p95": 2.2}` | Response time percentiles |

## What a report never contains

The report is built from counts and fixed vocabularies, so it has no field that could carry IP addresses, host or
domain names, URLs or paths, file or folder names, user names, e-mail addresses or other account details, user
agents, countries, configuration values, credentials of the installation, or log lines.

The HTTP request itself carries a `User-Agent: Theriac/<version>` header, and the network path sees the sending
machine's IP address; see [the collector](#the-collector) for what happens to it.

## When and how it is sent

- **Trigger:** Theriac's hourly housekeeping calls `usage.send()`. Opting in also sends the first report right away.
- **Rate:** after a successful delivery the next report waits at least 20 hours; after a failed one, it is retried on
  the next hourly run.
- **Transport:** one `POST` with a JSON body to `usage.endpoint` (default
  `https://usage.boykisser.cloud/v1/report`), with a 20-second timeout. Redirects are not followed. The endpoint must
  be HTTPS; plain HTTP is accepted only for a collector on the same machine (`127.0.0.1`, `localhost`, `::1`), for
  testing.
- **Local record:** the instance keeps the last attempt and the last successful report in its own database (`meta`
  table, keys `usage_last` and `usage_last_success`), so the dashboard can show exactly what was delivered.

To send to a collector of your own, set `usage.endpoint` in `strata.json`; deletion requests then go to the same
host (`/v1/delete` beside `/v1/report`).

## Inspecting, disabling and deleting

**Health › System › Theriac Pulse** in the dashboard (owner only):

| Control | What it does |
| --- | --- |
| **Preview report** | Builds the report now and shows it as an overview or raw JSON, without sending it. The deletion key is hidden |
| **View last submitted report** | Shows the report saved locally after the collector acknowledged it |
| **Last submission**, **Latest attempt** | When the last report was delivered, and the outcome of the last attempt, failures included |
| **Disable reporting** | Stops sending. Reports already delivered stay at the collector until they expire |
| **Delete submitted statistics** | Disables reporting, asks the collector to erase every report stored under this installation ID, then forgets the ID and key. Opting in again later starts a new, unrelated ID. If the collector cannot be reached, the ID and key are kept so the deletion can be retried |

From the command line, without sending anything:

```bash
python usage.py --home <instance-folder> --show
```

Backups never carry Theriac Pulse state: a backup leaves out the `usage` settings, and a restore keeps the destination
installation's own consent, ID and key. Before uninstalling, use **Delete submitted statistics** if you want earlier
reports removed.

## The collector

The default collector is operated by the Theriac developer. Its source is not part of this repository. As operated,
it:

- accepts only `POST /v1/report` and `POST /v1/delete` (JSON, at most 32 KB) and answers every other request with 404;
- re-validates every report against a fixed schema: unknown keys are dropped, and a wrong type, an out-of-range number
  or a string outside the expected vocabulary rejects the whole report;
- stores, per installation ID, one report per UTC day, the hour it arrived and the SHA-256 of the deletion key, and
  never the raw request body, headers or sender IP address;
- writes no access log, and uses the sender's address only in memory, for rate limiting;
- deletes reports after 400 days, and erases everything stored under an ID when it receives that ID's deletion key;
- has no read API. The data is viewed only on the collector's own machine, as totals and distributions; it is not
  sold, shared or combined with other data.

The endpoint is reached through Cloudflare and a Cloudflare Tunnel, which handle the connection and see the sender's
IP address under Cloudflare's own policies. A collector configured through `usage.endpoint` can log and retain data
differently.

## What you can and cannot verify

Everything that leaves your installation can be checked locally: read `usage.py`, compare **Preview report** or
`usage.py --show` with **View last submitted report**, or point `usage.endpoint` at a collector you run yourself and
look at what arrives. What happens after the report reaches the developer's collector, described in
[the collector](#the-collector), is a statement of how it is operated; you cannot verify it from your side. If that
is not acceptable, leave Theriac Pulse off or set `THERIAC_NO_USAGE=1`.
