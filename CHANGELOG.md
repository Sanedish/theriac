# Changelog

Notable changes to Theriac, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0, a minor version (0.6.0)
is a feature release and may contain breaking changes, which are listed with migration steps; a patch version (0.5.1)
contains fixes. Releases also carry a name from Greek mythology; tags and the dashboard's update check use the number.

Published releases, with their downloads, are on [GitHub Releases](https://github.com/Sanedish/theriac/releases).

## 0.6.0 · Kairos (Theriac build, 2026-12-07)

Corium is now **Theriac**. The built-in dashboard, setup, public pages, and e-mails use the new name. See
[upgrade compatibility](docs/RENAMING.md) for existing installations, custom branding, and script identifiers.

Kairos brings demand-driven video and audio delivery, per-request transcoding, metadata scrubbing and GPU-assisted
media processing; origin time-to-first-byte and request search in the dashboard; themes and a privacy mode; durable
alert delivery with webhook profiles; setup planning and integrity checks; and hardening of sign-out, revocation and
backup restore.

### Breaking changes

- **A backup restore signs everyone out, the owner included.** Backups no longer contain sessions, e-mailed sign-in
  codes or invite and password-reset links, and a restore empties these tables, also when the backup was made by an
  older version. *Migration:* sign in again after a restore with the restored accounts, and send new invites for any
  that were still open.
- **The installer no longer sets up the public statistics page.** 0.5.1's `setup.py` could create the `stats.<domain>`
  DNS record, tunnel route, listener and service; 0.6.0 does not. *Migration:* existing installations keep what is
  already set up. For a new statistics host, add the DNS record, tunnel ingress, the proxy drive, feed access and the
  Telemetry service yourself ([telemetry/site/README.md](telemetry/site/README.md)).
- **Bundled error pages are three single files.** `static/errors/` now holds `403.html`, `404.html` and `502.html`;
  the per-status folders of 0.5.1 (`not-found/`, `forbidden/`, `server-error/`, `service-unavailable/`,
  `gateway-timeout/`, `maintenance/`, `_shared/`) are gone from the code folder. *Migration:* pages already copied to
  an error-page drive keep working; review the paths under **Site › Serving › Site › Error pages** and point statuses
  without a page of your own at one of the bundled files.
- **New and raised package requirements:** `pypdf>=7.1.1` is new, and the minimums are now `Pillow>=13.0.0` and
  `brotli>=1.2.1` (security fixes). *Migration:* run `python setup.py` after updating the code; it installs or updates
  the packages in `vendor/`.

### Added

**Media delivery**

- On-demand video playback: append `?video=play` to a video URL. In **Automatic** mode, compatible H.264/AAC MP4 files
  play directly; otherwise the player requests fragmented MP4 segments that are encoded as they are needed. Seeks
  fetch the requested segment first, and overlapping viewers reuse cached segments. Existing installations keep the
  complete-file strategy until it is changed under **Site › Media › Settings**.
  ([media/DESIGN.md](media/DESIGN.md#77-demand-driven-playback))
- Segmented audio: the audio player streams six-second segments, shows embedded and sidecar lyrics (with optional,
  administrator-controlled LRCLIB lookups), and shows the cover from `?art=1`, a cached WebP of the embedded or folder
  image. `?full` returns the file with Range support.
- Transcoding profiles: a default output format and bitrate per media type, per-source **Format Rules**, and
  **Requestable Formats** that decide which client-requested conversions (`?f=mp3&q=128`) are allowed. Image requests
  accept a height (`?h=`) as well as a width.
- Metadata controls under **Settings › Metadata**: delivery policies that strip embedded metadata and location data
  from images, video, PDF, Office and SVG files and can stamp an origin notice; per-file overrides, an inspector and
  editor, and prior versions kept on edit. `?nocompress` and similar bypass requests still follow the policy.
- GPU-assisted image and video stages with CPU fallbacks; the Media view lists encoder, decoder and compute
  capabilities separately. AVIF and WebP encoding stays on the CPU.

**Dashboard and traffic**

- Origin time to first byte: Caddy records it when it writes the response headers (`Server-Timing: corium-ttfb`), the
  Summary's Latency tile and origin warnings use the five-minute p95, and request details show TTFB beside the full
  transfer time. The API exposes `win.ttfb`, `win5.ttfb` and `ttfb_ms` per request.
- Request search with server-side filters (`st:4xx`, `ms:>500`, `cl:firefox`, `si:1M-5M`, `-cl:bot`, `st:403|404`,
  wildcards), shown as chips with a key reference.
- Request logging of query strings, with credential-like values stored as `***` (`"log_queries": false` turns it off),
  and of `Range`, `Content-Range`, `Accept` and `Content-Length`.
- The Summary's edge-cache tile shows Cloudflare's 24-hour zone figures.
- Appearance: Classic and Modern interface styles, colour palettes with light and dark variants, background colours,
  patterns and pictures, and a colour picker, applied before the first paint and on the sign-in pages.
- Privacy mode replaces IP and e-mail addresses, names, hostnames, paths, user agents, locations and secrets before
  they are drawn, copied or exported, with **Hidden**, **Masked** or **Shown** per category.
- **Settings › Warnings**: acknowledge or ignore individual warnings, restore silenced ones, ignore a hostname in
  **Health › Origins**, or turn the warning strip off.
- A boot screen that waits for the data before showing the dashboard, logo loaders, hover tips with figures for
  charts and truncated text, and the storage analysis API across all drives.
- **Settings › Branding**: sign-in background, accent colour and the public-page watermark.
- An optional visual page builder for error pages (GrapesJS, downloaded and hash-checked on first use)
  ([docs/automation-and-design.md](docs/automation-and-design.md#optional-visual-page-builder)).
- Corium Telemetry (the public statistics page) can take its appearance from the dashboard's theme settings, and
  serves content-hashed assets with Subresource Integrity ([telemetry/site/README.md](telemetry/site/README.md)).

**Operations and accounts**

- Durable notification delivery: attempts, retries and dead letters are recorded, and a destination can be paused or
  a failed delivery retried. **Settings › Webhooks** configures alert, status, report and board messages for Discord,
  Slack, ntfy and JSON receivers, with separate public and private channels; public status messages take their cause
  from a fixed list, so no internal detail reaches them. ([docs/automation-and-design.md](docs/automation-and-design.md#alert-delivery))
- `setup.py --plan` previews every installer change. **Health › System** shows the dependency inventory, release
  information, on-demand [OSV](https://osv.dev) checks and a comparison against a local file integrity baseline
  ([docs/administration.md](docs/administration.md)).
- Remote administrator sign-in through an HTTPS `public_dashboard_url` behind a trusted local reverse proxy; the
  listener stays on loopback.
- Owners with an authenticator app can confirm their e-mail address and use an e-mailed code instead
  (`/login/2fa/email`).
- Adding or enabling a blocklist entry that covers your own address asks for confirmation first.

### Changed

- The opt-in usage reporting introduced in 0.5.1 is now called **Corium Pulse** (**Health › System › Corium Pulse**).
  Its controls require an owner session, backups keep the destination's consent and reporting ID, and
  [docs/USAGE-STATISTICS.md](docs/USAGE-STATISTICS.md) now covers the collector and what can be verified. Settings
  keys (`usage.*`), the endpoint and the opt-out variables are unchanged.
- Overlapping drives: when folder drives share a hostname and URL prefix, the first drive in order that has the path
  answers, instead of the first drive answering everything. Transform, Media, the scan gate and link previews follow
  the chosen drive. Review drive order where shared paths are intentional.
- Automatic bans score repeated requests to one path separately from scans across credential and scanner paths. Edge
  unblocks are tracked until synchronized, and when the Cloudflare custom-list quota is exhausted the blocklist can
  sync as an inline WAF expression.
- Signing out and revoking sessions report success only once the change is stored; otherwise the API answers 503 and
  the affected sessions stay refused until a retry succeeds.
- The default logo and favicon have a transparent background; `favicon.svg` follows the browser's light or dark theme,
  and a favicon set under **Settings › Branding** still replaces it.
- Dashboard assets are served as content-versioned bundles with ETags, and CodeMirror loads only when an editor opens.
- Repository links and the update check point to `Sanedish/theriac`.

### Fixed

- A later drive on a shared hostname and prefix was unreachable for paths only it had.
- Pictures encoded in the background were stored under a cache key that requests did not look up (the key now
  includes the host), so they were encoded again on first request. The worker's memory limit is now set per output
  format, and the `X-CDN-Image-Reason` header says why an original was served (`deferred:budget`, `too_large`).
- Link-preview pages declared `og:image:type: image/jpeg` while the card was served as WebP or AVIF.
- Dashboard activity from members was rejected unless they could also read the audit log, and the dashboard dropped
  rejected batches silently.

### Security

- Revoking an account's sessions, changing or resetting its password, disabling it or changing its access now also
  ends sign-ins waiting for a second factor and voids outstanding e-mailed codes; a pending sign-in is checked
  against the account's password and revocation state again when the session is issued.
- A session revoked while its database delete failed can no longer be loaded back from the database, and loading a
  session can no longer race a concurrent revocation.
- Backups exclude sign-in state, so a restore cannot bring back a session, code or reset link revoked after the
  backup was made.
- Writing one's own dashboard activity needs only a signed-in account; reading the audit log still needs
  `audit.read`. Activity events are stored as client-reported.
- Pillow 13.0.0 and brotli 1.2.1 minimums (see Breaking changes).
- The gallery listing filter, the folder-preview checks and static error pages from 0.5.0 and 0.5.1 are kept and
  covered by regression tests against a real Caddy (`tests/gallery_listing_test.py`, `tests/audit_nov_test.py`).

### Removed

- The installer's `stats.<domain>` provisioning (see Breaking changes).
- The per-status error-page folders under `static/errors/` (see Breaking changes).

### Upgrading from 0.5.1

1. Back up the code folder, every instance home (`strata.json`, `data/`, `generated/`) and the Caddy and
   `cloudflared` configuration. Keep the code and data backups together.
2. Replace the code, then preview with `python setup.py --plan --home <instance-folder>` and run `python setup.py`
   to update the packages in `vendor/`.
3. Keep `strata.json`, `data/.env`, the `STRATA_*` variables and the service names as they are. Restart Corium and the
   Transform, Media and Telemetry services you use, and reload open dashboard tabs.
4. Apply the site configuration once (**Site › Serving › Caddy config & history**) so Caddy starts recording TTFB.
5. Review error-page paths, drive order where drives overlap, Cloudflare cache rules for segmented playback, and the
   metadata policies.

## [0.5.1] - 2026-11-08

Security and fix release. Gallery listings leave out entries hidden or forbidden by the drive's rules, and folder
link previews draw only pictures the upload scan has released and reach crawlers before the gallery route. Adds
opt-in usage statistics and an installer step for the public statistics page.
[Release notes](https://github.com/Sanedish/theriac/releases/tag/v0.5.1).

## [0.5.0] - 2026-11-06

Strata is renamed **Corium**; names on disk stay for in-place upgrades ([docs/RENAMING.md](docs/RENAMING.md)). Error
pages are served as static files with their reason in `Server-Timing`, plus fixes for placeholders, tunnel routes,
second-factor limits and file permissions. Redesigned media settings, motion, e-mail templates, and GPU video encoding
on NVENC, Quick Sync, AMF and VAAPI with failover between GPUs.
[Release notes](https://github.com/Sanedish/theriac/releases/tag/v0.5.0).

## Nightly notes, 2026-10-25

Development notes on top of 0.4.1. Most of these shipped in 0.5.0; the themes, privacy mode, hover tips, warnings
settings and the Webhooks page first shipped in 0.6.0.
### Dashboard

- **Privacy mode hides everything sensitive:** the eye button used to blur IP and e-mail addresses only. It now hides IP, MAC and e-mail addresses, user and account names (and profile pictures), domains and hostnames, request paths, query strings, links and referrers, file, folder and drive names (and thumbnails and previews), user agents, countries and edge locations, and keys, tokens, webhook addresses and Cloudflare IDs, in tables, charts, tooltips, menus, dialogs, notifications, the command palette and the page title; copying and CSV / JSON exports are masked too. The text is replaced before it is drawn (no blur to undo, nothing to copy out), found by pattern, by the names the API returned and by table column, so it also holds after the live refresh redraws a view. Settings › Preferences › Privacy sets each category to Hidden, Masked (a hint stays: `203.0.•••.•••`, `a•••@example.com`, `/i•••/p•••.jpg`) or Shown, and whether the dashboard starts with privacy mode on, off or as you left it. Hidden is the default everywhere. (`censor.js`, `censor-ui.js`, `app.js`, `dashboard.css`, `index.html`)
- **Themes:** Settings › Appearance › Themes adds an interface style (Classic, or Modern: a floating sidebar and content as rounded cards with softer type), colour palettes beside the built-in Slate (Graphite, AMOLED black, Mocha, Forest, Violet, and Custom from any tint; each has a light and a dark variant), and page backgrounds (a solid colour from a swatch row or any colour, the patterns Dots, Grid, Blueprint, Diagonal, Waves, Hexagons and Grain drawn in the text colour on the palette or a colour you pick, or your own picture) with Pattern strength, Dim, Blur and Panel opacity sliders; the panels turn to glass over a background. The choices are preferences (synced when Sync is on, applied before the first paint, also on the sign-in pages) and are in the command palette (Ctrl K). An uploaded picture is scaled down and stays in that browser. (`themes.css`, `themes.js`, `boot.js`)
- **Themes, fixed:** the theme no longer starts in Slate and switches about half a second later (its "palette" setting shared a name with the command palette's open state, so every page load reset it until the synced preferences arrived; theme settings are now named `look…` and the old ones are moved over once). A background shows through again: a picture was hidden behind the solid page colour, and the panels stacked their glass three layers deep (under 1 % showed through); now there is exactly one glass layer everywhere and the defaults are lighter (Panel opacity 62 %, Dim 20 %). The glass no longer changes the colour tokens or uses backdrop-filter, which had made selected pills' text translucent and squeezed the file editor and lightbox into the content column.
- **Modern in every view:** Insights, Challenger, Health › System and Edge, Files › Analyze, Upload, Network, Accounts and Webhooks now show rounded cards with gaps in the Modern style too. dashboard.css flattens every view into a ruled grid with ID-level rules, which beat the Modern classes; `modern.css` section 9 undoes that layer in Modern only, and Classic is unchanged.
- **Alerts, in the dashboard's own look:** critical alerts use the same red as "DOWN" and the alert badges (the accent's hot shade) instead of a second, softer red, and warnings a plain amber. The status strip, tiles, cards and table rows mark a problem with a solid bar and coloured text on their usual background, with no tinted panels; the strip's label is set in the dashboard's capitals. A sidebar entry with a critical problem (Health › Origins while an origin is down) keeps a red row whether it is open or not, and its tab in the row above the view turns red too.
- **Ignore a hostname:** right-click a hostname in Health › Origins › Ignore this hostname. Its row turns grey ("ignored · down"), it leaves the sidebar's "N down" count and the alerts, and it is listed in Settings › Warnings; right-click again (Stop ignoring) or Restore there to undo.
- **Dynamic alerts can be switched off:** the switch (formerly Dynamic Component Attention under Appearance) is now the first row of Settings › Warnings. Off, the dashboard behaves as before: no strip and no extra colouring; problems show only in the sidebar badges and the tables.
- **Settings › Warnings:** silenced warnings are managed on their own Settings tab instead of in the status strip and a row under Appearance. It lists what the strip shows now (Acknowledge / Ignore each) and every silenced warning, ignored or acknowledged, with whether it is happening right now, a Restore button each and Restore all; a warning that is not happening any more keeps its name. With Dynamic Component Attention off the tab says so and offers to turn it on. The strip no longer opens a list of silenced warnings: "N silenced" (or "Manage" while everything is acknowledged) opens the tab, and the row under Appearance links to it.
- **Summary traffic chart, calmer:** the chart keeps its labelled axes (requests left, bandwidth right, real times underneath), smoothed trend, average, peak and hover tip, with less on top of each other: the trend is the one strong line over the raw requests drawn as a soft fill, bandwidth is one thin smoothed line, errors have their own lane under the plot instead of bars over the lines, and the floating "avg" and "peak" labels are gone. One row of figures (Average, Peak, Errors, Bandwidth, Trend) above the plot is also the legend, each with the mark it has in the plot; the unit (per second, per 15 min, ...) is in the panel's subtitle. The Cloudflare edge locations moved out of the Traffic panel into their own band above the health graphs. The panels keep a usable height and the Summary scrolls on a short window instead of squeezing the chart.
- **Media settings, redone:** Site › Media has its own Overview and Settings tabs. Settings uses the same panels, switches and segments as the main Settings page (Image delivery, Upload scanning, Image quality, Image encoding, Video, Video quality, Video limits), has a filter, and only shows what applies to the current choices: WebM shows its codec and CRF, MP4 on a GPU shows the GPU preset, GPU choice and GPU decoding. Changed rows are marked and a bar at the bottom saves them together (Save & apply) or discards them. The traffic tiles stay out of the way, as on other settings pages.
- **Simpler Site navigation:** Serving, Links, Compression and Media are plain tabs; the Compression pop-up menu is gone. Compression has its own Store, Run log and Served tabs; actions such as Scan now and Edit ingress sit apart from the tabs.
- **Consistent headings:** every panel heading has an icon, as on the Settings page.
- **Motion:** overlays, sheets and toasts animate in and out, view switches slide, changed live numbers roll, theme changes cross-fade, the sidebar selection grows into place and categories fold smoothly (`motion.css`, `motion.js`). Settings › Reduce motion and the system setting turn it off.
- **Hover:** bars in Edge and History, the Insights heat map, stacked bars and bar lists light up under the pointer while the rest dims, and one floating tip shows the hovered mark's numbers (Edge: requests, cache hits, origin, bytes, visitors, threats). Text that is cut off with an ellipsis shows in full when the pointer rests on it, anywhere in the dashboard; titles on table cells use the same tip. (`hover.css`, `hover.js`).
- **Query strings in Requests:** the log now keeps the query string of each request (`req.qs`, up to 600 characters) and Requests shows it after the path, in the request details, in the CSV / JSON export and as one row per parameter in the hover tip; the filter box searches it too. Values that look like credentials (the `sig` of a signed link, tokens, keys, passwords, sign-in codes) are stored as `***`, so nobody can replay a link from the log. Requests logged earlier keep showing `?…`. `"log_queries": false` in `strata.json` turns it off.
- **One copy per port:** Strata, its feed and gate, Telemetry and Transform now hold their ports exclusively (as Strata Media already did). On Windows a second copy of a service, for example a scheduled task that started twice, could bind the same port and quietly take part of its requests; now it exits with "can't listen … is it already running?". Strata binds its admin port before anything else, so a second copy stops before it touches the database. A port the feed or gate can't get is logged and the admin UI keeps running.
- **E-mails in the error-page look:** alerts, the daily / weekly report, test messages, sign-in and new-address codes, invitations and password resets are rebuilt as e-mail-safe HTML (tables, inlined styles, dark mode, phone layout) in the style of the error pages, with the site's name and accent colour and a plain-text version. Subjects now start with the site's name instead of `[Strata]`.
- **Settings › E-mails (owner only):** change the subject, HTML, CSS and plain text of each e-mail with CodeMirror, a live preview (light / dark, wide / phone, HTML / text) on sample data, a list of the variables to insert, a test send to your own address and a reset to the default. Saved per instance in `strata.json` (`emails`); untouched parts follow the defaults. Values are escaped (`{{name}}`; `{{{name}}}` only for the lists Strata builds), subjects stay one line, and a template that fails falls back to the default (`mailtpl.py`). **Demo** buttons next to the settings that cause each e-mail (Alerts › Delivery for alerts and the report, Accounts for invitations and reset links, Settings › Account for sign-in and new-address codes) send the owner a sample to their own address; demos stop at half the hourly e-mail limit so sign-in codes always get through.
- **Corium everywhere you look:** the dashboard, sign-in and set-up pages, error pages, e-mails, webhook messages, the public statistics page, log and error messages, Cloudflare rule descriptions and the authenticator-app label for new set-ups say Corium instead of Strata, as in the Corium repository (docs/RENAMING.md there). Names stored on disk, in browsers or in scheduled tasks keep the old name for now: `strata.py`, `strata.json`, `STRATA_*` variables, `X-Strata` headers, cookies, the `.strata-*` folders and the Strata service / task names. A brand set under Settings › Branding still wins.
- **Settings › Webhooks (owner only):** in the look of the other settings pages: a **Webhook** panel (pick one or paste a new address), **What it does** (a switch per job and a Private / Public choice) and **How it does it** (only the rows those jobs use); changed rows are marked and one bar at the bottom saves, discards or deploys, as on Media › Settings. **1 Which webhook?** pick one, or paste the address of a new one. **2 What does it do?** pick its jobs (Alerts, Status updates, Status page, Stats board, Reports) and who reads the channel (only you, or the public). **3 How does it do it?** only the settings those jobs use: bot name, avatar, link, cards or one-line messages, colours, footer, thumbnail, a role / user / @here mention and when it fires, the alert level, the report's and the board's figures in your order, and how often the board updates. A Discord look-alike preview sits beside it, with the message JSON (per event, with variables) under Advanced. **Deploy** saves and shows it in the channel: it posts or updates the board, or else sends one message saying what the channel will get. Works for Discord, Slack, ntfy and plain JSON receivers (`hooks.py`; settings in `strata.json` › `webhook_profiles`, keyed by a hash of the address; the addresses stay in `data/.env`). `/webhooks` opens the page; Alerts › Delivery links to it.
- **Public webhooks work like a status page:** a public site going down or coming back is its own message with when it started, when it ended, how long it was down and the cause (Timeout, HTTP 502, DNS failure, Connection refused, TLS error, ...). The cause comes from a fixed list, never from the probe's error text, so internal addresses, ports, paths, user names and private services never reach a public channel, whatever a template says. The status page lists each site with its state, response time and uptime, then the recent incidents; the report and the board can show Downtime and Recent incidents too. Messages have no emojis; the colour bar shows the level.
- **Fix: stacked drives.** Two folder drives on the same address (a hostname in common, and the same URL prefix, or one under the other's) used to leave the later drive unreachable: the first one answered every URL with its own file or a 404, so whatever only the second drive had (its files, their `?w=` variants and link previews) was never served, whatever the access rules said. Now the first drive in drive order that has the path answers, and the last one answers for what none of them has. Caddy checks this once per request, after the access rules, and the link modifiers, Corium Media, the scan gate and link previews follow the drive it picked. The URL tester shows which drive answers and which drives share the address. Drives that don't share an address get exactly the config they had.
- **Fix:** Settings on a phone was wider than the screen (a panel that spans both columns kept a second column).
- **Fix:** a link straight to a view (e.g. `/webhooks`) could open the last-used view instead.
- **Fix:** a `local/` folder without `__init__.py` (for example the one `tests/demo.py --dev` leaves behind) no longer stops Strata at start-up.

### GPU video encoding

- **Every GPU type:** the video encoder can be CPU, Auto, NVENC (NVIDIA), Quick Sync (Intel), AMF (AMD, Windows) or VAAPI (Intel / AMD, Linux). Hardware output is H.264 in MP4; WebM stays on the CPU. The GPU quality and preset settings apply to all of them.
- **Proven, not assumed:** each GPU gets a one-frame test encode. A build that merely lists NVENC (for example ffmpeg 9 with an NVIDIA driver older than 610) is no longer picked; the dashboard says why and what to do.
- **Right ffmpeg automatically:** when no ffmpeg path is configured, Strata tries every installed build (PATH, winget, unpacked zips in `C:\ffmpeg*`, Program Files, Chocolatey, Scoop, jellyfin-ffmpeg) and uses the first one that drives a GPU for GPU jobs.
- **Several GPUs:** all NVIDIA cards (via nvidia-smi) and every VAAPI render node are found. Jobs are spread over all usable GPUs, or pinned to one (Video settings > GPU). A GPU that fails a job rests for 10 minutes and the job moves to the next GPU, then (Auto) to the CPU.
- **Dashboard:** Tools and Video settings list each GPU with its driver, state and a hint. Settings saved in the dashboard now reach the media worker even when the Caddy config does not change.
- **GPUs encode at the same time:** the media worker runs one video per GPU in parallel instead of taking turns. **Jobs per GPU** (Video settings, `video.gpu_jobs`, 1 to 8, also per GPU id or backend) runs several on one card; GeForce drivers limit parallel NVENC sessions. A card that refuses an extra session is given fewer jobs for 10 minutes instead of being benched. CPU (WebM, software H.264) encodes and image encodes still run one at a time, and a second parallel encode only starts with CPU and memory headroom left, so security scans keep running.
- **GPU decoding:** while the video encoder is not CPU, the GPU also decodes the source (**GPU decoding**, Video settings, `video.gpu_decode`, on by default). NVIDIA jobs keep every frame on the card from decoder to encoder when the ffmpeg build has `scale_cuda`, so the CPU mostly handles audio. WebM jobs in Auto are still encoded on the CPU but decoded on the GPU. Rotated phone videos are decoded on the GPU and turned on the CPU. A format the GPU cannot decode (ProRes, 4:4:4 H.264, AV1 on older cards) is retried with CPU decoding by itself and no longer rests the GPU; job results show where each video was decoded. Images are still encoded on the CPU (no common GPU encodes AVIF or WebP).
- **Safer job leases:** every claim gets its own lease token, so a job that timed out and was picked up again (by another GPU slot or worker) can no longer be extended or completed by the stale run.

### Error pages

- **Reasons:** an optional reason when moving files to the trash, deleting them from the trash (`/api/files/trash/delete`), or on Hide / Forbid / IP / country / hotlink rules. The 403 / 404 page shows it.
- **Maintenance mode** per drive (Serving > Drives > Maintenance): its hostnames / prefix answer 503, 502, 504 or 500 with the maintenance page and *What happened?*, *Who is affected?* and a return time. The LAN can optionally keep working. API: `POST /api/serving/maintenance`.
- **Fallbacks:** every error page setting takes several paths separated by spaces; the first that exists is served.
- **More pages:** separate 500, 503, 504 and maintenance pages (503 / 504 fall back to the 502 page).
- **Assets folder** (Site > Error pages): served on every host, so error pages render on service hostnames too. Pages in it run as Caddy templates: they get the Cloudflare Ray ID and the reason (`{{placeholder "http.vars.strata_reason"}}`, base64url JSON). The built-in pages read it as well.

## [0.4.1] - 2026-10-17
### Security

- **Drive roots:** only the owner (or an owner-issued API key) can add a drive outside the configured storage roots. Administrators could previously mount Strata's own folder and edit it through Files.
- **First-run setup** requires a loopback client *and* a localhost Host header, closing a DNS-rebinding path to owner creation.
- **Filesystem links:** public Transform/Media paths, ZIP downloads, copy jobs and zone permission checks no longer follow symlinks or Windows junctions out of the selected tree.
- **Request framing:** negative, duplicate or ambiguous `Content-Length` / `Transfer-Encoding` are refused; chunked uploads validate sizes, terminators and trailers.
- **Uploads:** a failed chunk retry can no longer corrupt an accepted chunk; resumable uploads respect `upload_max_bytes`.
- **Single-use credentials:** e-mailed codes, invites and reset links are consumed atomically; authenticator and recovery checks are serialized.
- **Analytics-only accounts** no longer receive visitor IPs, scanners or raw requests without `analytics.visitors`.
- **Session revocation** is case-insensitive, matching sign-in.
- **Malformed input hardening:** non-ASCII signed-link signatures, gate CSRF tokens, trust cookies and Unicode digits in 2FA codes are rejected cleanly instead of raising server errors.
- Pillow minimum raised to 12.3.0; `setup.py` checks installed versions, not just presence.

### Bot protection

- One-switch activation with an automatic challenge rule, an option to challenge direct download tools, and **Under Attack Mode** (harder puzzle for a set time).
- Under Attack Mode now ends on time even with no dashboard open, and Anubis is restarted so the normal difficulty actually applies again.

### Media

- Video settings in the dashboard: encoder (CPU / NVENC / auto), codec, presets and quality. Changed settings produce new variants instead of reusing stale ones; NVENC failures in auto mode fall back to software.

### Fixes

- A malformed `Referer` no longer drops a whole batch of traffic log lines.
- Network view shows a clear message when the tunnel config is missing instead of a 500.
- Upload cancel / retry races, modal focus handling, and the connection indicator.
- Storage analysis filters ignore `inf` / `nan` instead of failing.

After updating: restart Strata (and its Transform/Media helpers), refresh dashboard tabs, and on older installs re-run `python setup.py` to pick up the new Pillow floor. Full details: `docs/security-audit-2026-10-15.md`.

---

## [0.4.0] - 2026-10-14
### Security

**Secrets now live in** `data/.env`**, this was done so**`strata.json` no longer holds anything sensitive.

- API keys, tokens, SMTP password, webhook URLs, owner account's password hash, authenticator secret and recovery codes, as well as cookie and link-signing secrets for Anubis now all go to `<instance>/data/.env`.
- The file is written atomically and locked to the account Strata runs as, SYSTEM and Administrators (mode `0600` on Linux). This task is reoccuring, so handwritten files are automatically locked.
- Secrets are automatically moved from `strata.json`to `<instgance>/data/.env`, machine environment values will be respected and treated as overwrites.
- Secrets no longer appear in `strata.json`, its backups, logs, or the JSON files handed to Transform, Media and Telemetry. Those helpers read `data/.env` themselves. The telemetry feed token moved out of `telemetry.json` too.
- `setup.py` writes secrets to `data/.env`, and the `strata.json` backup it makes has them stripped.
- The dashboard hints now say "set `CF_API_TOKEN` in `data/.env`" instead of pointing at `strata.json`.

**Hardening**

- **Symlink escapes.** The drive-boundary check now runs even when the target doesn't exist yet, so a new file under a symlinked folder can't leave the drive. Paths on another drive (Windows) get a clean 400 instead of a crash. The bin refuses to restore a symlink and ignores any folder Strata didn't create.
- **Webhooks and remote upload.** Alert webhooks go through the same guarded connection as remote upload. Loopback, private LAN, link-local, cloud-metadata and Tailscale/CGNAT (`100.64.0.0/10`) addresses are refused, DNS tricks and redirects included. Bracketed IPv6 hosts are handled, and every redirect hop is re-checked.
- **Account deletion** now removes the account's sessions and unfinished uploads, including their temp files.
- **Owner account** follows `strata.json`: if you change the owner's username or password hash, it updates on the next start.
- **Invite links** are rate-limited like sign-in, so tokens can't be guessed by brute force.
- **Scoped accounts** only learn about duplicate files that sit inside their own zones.
- **Path fields** (placeholder folder, error pages, URL paths in rules) go through the file manager's own name rules, eliminating `..`, backslashes or odd segments.
- `python auth.py` strips only the BOM that Windows PowerShell adds to piped input. Leading spaces in a password are kept.
- The duplicate finder checks its column name before it goes into a query. While it was never reachable from the outside, it just shouldn't be a string you have to trust.

**Heads-up:** webhooks to a service on your LAN (a self-hosted ntfy, Gotify, Home Assistant) are now refused. That's deliberate. If you need it, open an issue and an opt-in allow-list can be added.

### General

- **The address bar names the view.** `/health/logs` opens Logs, Back and Forward work, and a refresh keeps you where you were.
- **One look across the dashboard.** Views share the same raised surface split by hairlines, with no page-coloured gutters, rounded cards or shadows. The Accounts, web IDE and Network headers became a compact toolbar.
- **Clearer messages.** "Collecting, please wait…" replaces the old loading text together with improved dashboard error screns. Error page preview now fetches from `/errors/…` so it also works from nested URLs.
- **Windows file locks.** Files read before being replaced (the generated Caddy config, text files in the editor, static assets) are closed at once. `os.replace` no longer fails with WinError 32 when something still held a handle.
- **Tests.** New `tests/secrets_test.py`, updated installer, setup and run-all tests, and the demo uses the new secret layout.

### UI

- **Files -> Analyze**; Updated the fiddly blockchart with a graph-driven system lead by a Pi-Chart.
- **Conistency**; Cleaned up the user interface's consistency to match the dashboards intended blocky design and flat background.

- **Bot defense**: Added optional Anubis bot challenging; This system will likely be replaced by an in-house system in the future.

[0.5.1]: https://github.com/Sanedish/theriac/releases/tag/v0.5.1
[0.5.0]: https://github.com/Sanedish/theriac/releases/tag/v0.5.0
[0.4.1]: https://github.com/Sanedish/theriac/releases/tag/v0.4.1
[0.4.0]: https://github.com/Sanedish/theriac/releases/tag/v0.4.0
