# Theriac

Theriac is a self-hosted origin for files, media and web services behind Cloudflare. It drives a Caddy server through
generated, validated configuration, reads Caddy's access log into its own statistics, and runs the parts Caddy does not
have: an access-rule engine, a media pipeline, automatic bans synced to Cloudflare's edge, accounts with mandatory
two-factor sign-in, and a dashboard to operate all of it.

[![Latest release](https://img.shields.io/github/v/release/Sanedish/theriac?label=release)](https://github.com/Sanedish/theriac/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![Python 3.10+](https://img.shields.io/badge/python-3.10%2B-blue)
![Windows | Linux](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-lightgrey)

![The Summary page: live vital tiles, seven-day origin traffic chart, top files, Cloudflare edge locations, and Caddy, tunnel, storage and host health](docs/images/overview.png)

[Overview](#overview) · [Features](#features) · [Install](#install) · [Upgrade](#upgrading) · [Architecture](#architecture) · [Configuration](#configuration) · [Theriac Pulse](#theriac-pulse) · [Development](#development) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md)

> [!NOTE]
> Theriac was previously called **Corium**, and **Strata** before v0.5.0. Installation identifiers such as file names,
> `STRATA_*` variables, cookies and service names still use `Strata` so existing installations can upgrade in place.
> See [upgrade compatibility](docs/RENAMING.md).

## Overview

A typical installation is one machine on a home or office network: folders on local or network drives, a few
services on the LAN, and a Cloudflare zone in front. Visitors reach Caddy through a Cloudflare Tunnel, so the machine
needs no open inbound port. Theriac sits beside Caddy and `cloudflared`:

- It renders the Caddy site configuration from drives and access rules stored in SQLite, runs `caddy validate` on
  the result, and reloads Caddy only if validation passes. Every applied revision is kept and can be restored.
- It tails Caddy's JSON access log into SQLite, keeps 30 days of individual requests and 400 days of hourly rollups,
  and answers the dashboard from the rollups, so a year of statistics stays cheap to query.
- It talks to the Cloudflare API for DNS records, tunnel ingress, cache purges and the edge blocklist.
- It serves the dashboard and API on loopback, and runs image resizing, media processing, link previews and the
  public statistics page as separate loopback services that Caddy routes to.

The backend is Python with the standard library, SQLite and five packages (`brotli`, `zstandard`, `Pillow`, `pypdf`,
`qrcode`). The dashboard is plain JavaScript and CSS served as written, with no build step.

## Features

### Serving and access rules

A *drive* maps a folder, a static page or an upstream service to one or more hostnames and an optional URL prefix.
Rules on a drive or path allow, hide or forbid content, require a password or a signed link, set cache policies,
turn a folder into a gallery or an audio library, force downloads, redirect, or put a drive into maintenance mode
with a reason shown on the error page. Several folder drives can share a hostname and prefix; the first one in drive
order that has the requested path serves it, and the URL tester shows which drive answers.

Theriac can precompress static files with Brotli so Caddy serves the `.br` variant directly, and it serves LAN
services at public paths behind its own sign-in gateway (`gate.py`).

### Media pipeline

The optional media service (`media/`, design notes in [media/DESIGN.md](media/DESIGN.md)) handles images, audio and
video on demand:

- Image requests with `?w=` or `?h=` are resized and negotiated to AVIF or WebP. Background encodes share the cache key
  real requests use, and a circuit breaker serves the original when a request would wait too long; the
  `X-CDN-Image-Reason` header says why.
- Video URLs with `?video=play` open a player that direct-plays compatible H.264/AAC MP4 files or streams fragmented
  MP4 segments encoded as they are requested. Seeks fetch the requested segment first, and overlapping viewers reuse
  cached segments. Plain file URLs keep normal Range delivery.
- Audio rules open a full-page player with cover art, embedded or sidecar lyrics and six-second segments; `?full` and
  `?raw=1` return the file itself.
- Transcoding profiles set default formats per source type, and clients may request specific formats
  (`?f=mp3&q=128`) only where the administrator allows them.
- Video encoding and decoding use NVIDIA NVENC, Intel Quick Sync, AMD AMF (Windows) or VAAPI (Linux) when available,
  and fall back to the CPU otherwise.
- Metadata policies strip embedded metadata and location data from images, video, PDF, Office and SVG files on
  delivery and can stamp an origin notice; per-file overrides and an editor live in the file inspector.

| | |
| --- | --- |
| ![The gallery: a folder of wallpapers and videos as a thumbnail grid, with a filter, sorting by name, date or size, three tile sizes, fit and file names](docs/images/gallery.png) | ![The audio player: the album cover on a blurred background, title and artist, playback and volume controls, and a spectrum visualizer along the bottom](docs/images/music.png) |

Galleries (`gallery/gallery.html`) and the audio player (`player/player.html`) are Caddy templates you can edit. A
gallery lists only entries the drive's hide and forbid rules let through; the filtering happens in Caddy before the
listing reaches the page.

### Error pages and link previews

| | | |
| --- | --- | --- |
| ![The 404 page: Not Found, the requested URL and a link to the home page](docs/images/error-404.png) | ![The 403 page: Forbidden](docs/images/error-403.png) | ![The 502 page: Bad Gateway](docs/images/error-502.png) |

Theriac bundles single-file 403, 404 and 502 pages (`static/errors/`) that follow the visitor's light or dark setting
and take their colours from five CSS variables (`--bg`, `--text`, `--dim`, `--line`, `--accent`). Under **Site › Serving › Site › Error pages** you choose the drive and paths for 403, 404,
500, 502, 503, 504 and maintenance responses, with fallback paths. Error pages are served as plain files, never as
Caddy templates: the reason for a block or maintenance, the Theriac version and the Cloudflare Ray ID reach the page in
its `Server-Timing` header.

![Six link-preview cards: a code file as a repository card, a zip as a terminal listing, a PDF as a document cover, a program with hazard stripes and its SHA-256, a gallery folder of pictures, and a font file with its type and size](docs/images/previews.jpg)

When a link is shared in Discord, Slack, Telegram, X or WhatsApp, the preview crawler gets a card drawn for the file
type: a waveform for audio, a repository card for code, a listing for archives, a cover for PDFs, a collage for
gallery folders and a SHA-256 caution card for executables. Cards are generated after the access rules, so hidden or
held files never get one. Customize or disable them per file under **Files › Inspector › Embed**.

### Traffic and observability

| | |
| --- | --- |
| ![Requests: a live log with time, status, host, path, size, response time, country, client and agent](docs/images/requests.png) | ![Visitors: requests, unique visitors and data sent per country, with the share of people, link previews and bots](docs/images/visitors.png) |

- The Summary page shows five-minute p95 origin time to first byte, measured by Caddy when it writes the response
  headers (`Server-Timing: corium-ttfb`), next to request rate, errors, bandwidth and Cloudflare's 24-hour edge cache
  figures. **Health › Latency** keeps full-duration percentiles and the slowest paths.
- Requests can be searched with filters such as `st:4xx`, `ms:>500`, `cl:firefox`, `si:1M-5M` or `-cl:bot`, parsed on
  the server. Query strings are logged with credential-like parameters (`sig`, tokens, passwords, codes) stored as
  `***`; `"log_queries": false` turns query logging off.
- Visitor counts use HyperLogLog sketches in the hourly rollups; countries come from Cloudflare's `Cf-Ipcountry`
  header, so no GeoIP database is needed.
- Privacy mode replaces addresses, names, paths, hostnames, user agents, locations and secrets before they are drawn,
  copied or exported, for screenshots and screen sharing.

### Security

![Blocklist: automatic bans for single addresses and a /24 range, next to the Cloudflare edge sync panel](docs/images/blocklist.png)

- **Automatic bans.** Probe scoring separates repeated requests to one path from scans across credential and scanner
  paths (`/.env`, `/wp-login.php`). Bans escalate in duration, repeat offenders in one `/24` are banned as a range, and
  with a Cloudflare token the blocklist is synced to a Cloudflare custom list, or to an inline WAF expression when the
  list quota is used up.
- **Accounts.** Owner, Administrator and Member accounts with per-permission and per-folder grants, expiry dates, IP
  allowlists and session limits. Every sign-in needs a second factor: an authenticator app for the owner (with an
  e-mail fallback), e-mailed codes for everyone else. Accounts that can change more than files sign in only from
  loopback, private ranges or an explicitly configured HTTPS dashboard origin.
- **Secrets** (API tokens, mail credentials, webhook URLs, password hashes, signing keys) live in `data/.env`, written
  atomically and readable only by SYSTEM and Administrators on Windows or with mode `0600` on Linux.
- **Bot protection** with [Anubis](https://anubis.techaro.lol) is optional and off by default. Theriac downloads Anubis
  1.28.2 (checked against its SHA-256), writes its key and policy, registers the service and routes browser
  navigations through its proof-of-work challenge.

Security reports are handled as described in [SECURITY.md](SECURITY.md).

### Files, accounts and operations

![Files: folders with size, hits and data sent over 30 days, plus storage use, library breakdown and recent activity](docs/images/files.png)

- File management with chunked, resumable uploads (20 GB per file by default), version history, an upload scan gate,
  storage analysis across drives and a CodeMirror source editor with conflict detection.
- Alerts for bans, failed sign-ins, origin outages, disk space, latency and error rates, delivered by e-mail (SMTP or
  [Resend](https://resend.com)) or webhooks (Discord, Slack, ntfy, JSON) with retries and a dead-letter history.
  Public webhook channels get status-page messages whose causes come from a fixed list, so internal addresses never
  reach them. See [docs/automation-and-design.md](docs/automation-and-design.md).
- Backups of settings and database without secrets or sign-in state, dependency inventory with on-demand OSV checks,
  and file integrity comparison against a local baseline. See [docs/administration.md](docs/administration.md).
- An optional public statistics page, **Theriac Telemetry**, publishes redacted traffic aggregates from a loopback feed.
  See [telemetry/site/README.md](telemetry/site/README.md).

<p align="center"><img src="docs/images/mobile.png" alt="The Summary page on a phone" width="320"></p>

## Install

Theriac needs [Python 3.10 or newer](https://www.python.org/downloads/), [Caddy](https://caddyserver.com) 2 (developed
and tested with 2.11.9) and, for public access, [cloudflared](https://github.com/cloudflare/cloudflared) with a
Cloudflare zone.

To look around first, run the [demo](#try-the-demo): it needs none of these except Python.

### Windows

Install Python from python.org (the Microsoft Store build cannot run as a service), put the repository in a folder
such as `C:\Theriac`, and run the installer from there:

```powershell
python setup.py --plan   # preview every change, apply nothing
python setup.py          # or double-click setup.cmd
```

The installer installs the Python packages into `vendor/`, asks for the domain, storage folders and ports, backs up
and updates the Caddyfile and tunnel ingress, writes `strata.json` and `data/.env`, creates the owner account and
registers a Task Scheduler task. Open <http://127.0.0.1:8090> afterwards. Run `python setup.py` again at any time to
change the answers.

<details>
<summary>Installer options</summary>

| Command | Purpose |
| --- | --- |
| `python setup.py --check` | Check installed components and running services without changing anything |
| `python setup.py --plan` | Preview setup and service changes without applying them |
| `python setup.py --caddy <path>` | Use a specific Caddy executable |
| `python setup.py --no-service` | Configure without a background service; start with `python strata.py` |
| `python setup.py --home D:\sites\example.net` | Set up an additional, isolated instance in another folder (ports offset by 100) |
| `python setup.py --uninstall` | Remove the registered service, keeping configuration and data |

</details>

### Linux

Install Caddy and `cloudflared` from your distribution or their repositories, then:

```bash
sudo python3 setup.py --plan
sudo python3 setup.py
```

The installer registers a systemd unit. For tunnel restarts from the dashboard, set `instance.tunnel_restart` to
`{"kind": "service", "name": "cloudflared"}`.

> [!NOTE]
> Theriac is developed and run on Windows. The Linux code paths (systemd service, file handling) pass the test suite
> but have not been used in production. Reports from Linux installations are welcome; see
> [CONTRIBUTING.md](CONTRIBUTING.md#windows-first-linux-welcome).

### Mail and sign-in codes

Accounts other than the owner sign in with e-mailed codes, so configure mail under **Security › Alerts › Delivery**:
any SMTP server (465 with TLS, 587 with STARTTLS, or a relay on this computer without TLS) or Resend. The owner's
second factor and mail can also be set from the command line; restart Theriac afterwards.

```text
python auth.py --totp                    set up the authenticator app
python auth.py --totp off
python auth.py --smtp <host> <port> <user> <from address>
python auth.py --resend <api key> <from address>
python auth.py --email <owner address>
```

## Upgrading

> [!IMPORTANT]
> Read the upgrade notes of every release you skip in [CHANGELOG.md](CHANGELOG.md) before upgrading. For 0.6.0:
> restoring a backup signs everyone out, the installer no longer sets up the public statistics page, and `pypdf` is a
> new dependency.

1. Back up the code folder, each instance home (`strata.json`, `data/`, `generated/`), and the Caddy and
   `cloudflared` configuration.
2. Replace the code, keeping `vendor/` and any instance homes inside the folder.
3. Run `python setup.py --plan --home <instance-folder>`, then `python setup.py`: it updates the packages in
   `vendor/` to the versions `requirements.txt` requires, including security updates.
4. Restart the Theriac services and reload open dashboard tabs.

[docs/administration.md](docs/administration.md) covers integrity checks and recovery.

## Architecture

```mermaid
flowchart LR
    V[Visitor] --> CF[Cloudflare edge]
    CF -->|tunnel| CFD[cloudflared]
    CFD --> C[Caddy :8080]
    C -->|files| D[(Storage drives)]
    C -->|image, video, previews| T[Transform :8083<br/>Media :8084]
    C -->|access log| S[Theriac :8090]
    S -->|renders, validates, reloads| C
    S -->|DNS, purges, blocklist| CF
    A[Operator on the LAN<br/>or HTTPS proxy] --> S
```

Each service is its own process listening on loopback, holds its port exclusively, and can be restarted on its own.
Caddy is the only public listener.

| Port | Process | Purpose |
| --- | --- | --- |
| `8090` | `strata.py` | Dashboard and API (loopback only) |
| `8091` | Caddy | Optional LAN listener in front of the dashboard |
| `8080` | Caddy | Public site, the target of `cloudflared` |
| `8081` | `strata.py` | Redacted feed for Theriac Telemetry (loopback, bearer token) |
| `8082` | `telemetry/telemetry.py` | Optional public statistics page |
| `8083` | `transform/transform.py` | Image resizing, file versions, signed links, link previews |
| `8084` | `media/media.py` | Optional media pipeline: image formats, video and audio segments, upload scanning |
| `8085` | `gate.py` | Sign-in gateway for proxied services (`forward_auth`) |
| `8923` | `anubis` | Optional bot protection; metrics on `9923` |

Additional instances created with `--home` add 100 to each port.

## Configuration

Each instance keeps its settings in `<home>/strata.json` (defaults: `DEFAULTS` in [core.py](core.py)), its database
in `<home>/data/` and the generated Caddy configuration in `<home>/generated/cdn.caddy`, which the main Caddyfile
imports:

```caddyfile
import C:/Theriac/generated/cdn.caddy
```

<details>
<summary>Main settings in <code>strata.json</code></summary>

| Keys | Purpose |
| --- | --- |
| `instance.name`, `instance.id` | Display name and instance identifier |
| `public.hosts`, `public_base_url` | Served hostnames and the base URL of share links |
| `public_dashboard_url` | Optional HTTPS origin for remote administrator sign-in, behind a trusted reverse proxy |
| `storage_paths` | Folders to serve; the first becomes the primary drive |
| `caddy_exe`, `caddyfile`, `access_log` | Caddy binary, Caddyfile and JSON access log |
| `cloudflared_exe`, `cloudflared_config`, `instance.tunnel_restart` | Tunnel binary, configuration and restart method |
| `cloudflare.zone_id`, `cloudflare.zone_name` | Cloudflare zone; the API token is `CF_API_TOKEN` in `data/.env` |
| `alerts.provider`, `alerts.smtp`, `alerts.from`, `alerts.to` | Mail delivery and recipients |
| `listen`, `feed_listen`, `transform_listen`, `gate_listen` | Loopback listener addresses |
| `retention_days`, `raw_retention_days` | Rollup and raw request retention (400 and 30 days) |
| `upload_max_bytes` | Largest upload (20 GB) |
| `log_queries` | Keep query strings in the request log (`true`) |
| `usage.*` | Theriac Pulse consent and collector endpoint |
| `anubis.*` | Optional bot protection |

</details>

Secrets are never stored in `strata.json`. They are kept in `<home>/data/.env` (the list is `SECRETS` in
[instance.py](instance.py)), and environment variables set on the host take precedence over the file. Theriac moves
secrets it finds in older `strata.json` files into `data/.env`, and keeps `data/` out of backups and the code editor.

## Theriac Pulse

Theriac Pulse is Theriac's opt-in usage reporting. It is off until the owner agrees, either in the installer or in the
dashboard, and `DO_NOT_TRACK=1` or `THERIAC_NO_USAGE=1` keeps it off. When on, it sends one report a day: versions,
platform, bucketed hardware sizes, which features are enabled, and rounded storage and traffic totals. Reports
contain no addresses, hostnames, paths, file names, account details or log lines. The owner can preview the exact
report, see what was last delivered, switch reporting off, or delete everything submitted under **Health › System ›
Theriac Pulse**.

[docs/USAGE-STATISTICS.md](docs/USAGE-STATISTICS.md) lists every field, the transport, the collector's retention and
what you can and cannot verify.

## Development

```bash
python -m pip install -r requirements.txt
python tests/run_all.py --offline   # full suite in a throwaway home; drop --offline to include the SSRF check
```

The suite uses a stub Caddy unless `STRATA_CADDY` points to a real binary; with one, it also validates generated
configurations and sends real requests through Caddy. Browser checks run with Node against a demo instance:
`node tests/browser_smoke.mjs` and `node tests/traffic_chart_test.mjs`. See [tests/README.txt](tests/README.txt) and
[docs/route-index.md](docs/route-index.md).

### Try the demo

```bash
python tests/demo.py
```

This starts a temporary instance with a week of generated traffic and sample files on <http://127.0.0.1:8290>,
already signed in. Visitor addresses come from documentation ranges, and nothing outside the temporary folder is
touched.

<details>
<summary>Code layout</summary>

```text
strata.py          HTTP server, routes, sign-in flow and housekeeping
core.py            Configuration, log tailing, metrics and the SQLite schema
rollup.py          Hourly rollups, visitor sketches and latency histograms
rules.py           Access rules, Caddy configuration and automatic bans
accounts.py        Accounts, permissions, e-mailed codes and storage zones
auth.py            Passwords, sessions, TOTP and API keys
files.py           File operations, chunked uploads and versions
file_metadata.py   Metadata inspection, scrubbing and origin stamping
alerts.py          Alerts, mail delivery and health triggers
hooks.py           Webhook profiles (Discord, Slack, ntfy, JSON)
network.py         Cloudflare DNS, zones and tunnel ingress
cloudflare.py      Cloudflare API, edge blocklist and cache purges
compress.py        Brotli precompression
gate.py            Sign-in gateway for proxied services
anubis.py          Optional Anubis integration
backup.py          Backup and restore
usage.py           Theriac Pulse (opt-in usage statistics)
setup.py           Installer and service manager
static/            Dashboard (plain JavaScript and CSS)
media/             Media pipeline (see media/DESIGN.md)
transform/         Image resizing, signed links and link-preview cards
telemetry/         Theriac Telemetry, the optional public statistics page
```

</details>

## Documentation

| Document | Contents |
| --- | --- |
| [CHANGELOG.md](CHANGELOG.md) | Changes and upgrade notes per release |
| [SECURITY.md](SECURITY.md) | Reporting vulnerabilities, supported versions, running Theriac safely |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Development setup, code conventions, forks and naming |
| [docs/administration.md](docs/administration.md) | Setup planning, integrity checks, updates and recovery |
| [docs/automation-and-design.md](docs/automation-and-design.md) | Alert delivery, automations and the page builder |
| [docs/USAGE-STATISTICS.md](docs/USAGE-STATISTICS.md) | Theriac Pulse: what is reported and how to control it |
| [docs/RENAMING.md](docs/RENAMING.md) | Names that still say Strata, and why |
| [media/DESIGN.md](media/DESIGN.md) | Media pipeline design |
| [docs/route-index.md](docs/route-index.md) | HTTP routes and the capability each one needs |

Questions and bug reports go to [Issues](https://github.com/Sanedish/theriac/issues); vulnerabilities go through
[SECURITY.md](SECURITY.md).

## License

Theriac is released under the [MIT License](LICENSE). Read [forks and the name](CONTRIBUTING.md#forks-and-the-name-strata)
before distributing a modified build. Optional bot protection downloads [Anubis](https://github.com/TecharoHQ/anubis)
(MIT, licence in [third_party/anubis/LICENSE](third_party/anubis/LICENSE)). CodeMirror 5.65.21 and Lucide icons keep
their licences under `static/vendor/`; other credits are listed in the dashboard under **Settings › About**. How AI
tools were used in this project is described in [docs/md/ai_usage.md](docs/md/ai_usage.md).
