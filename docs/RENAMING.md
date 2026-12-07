# Theriac upgrade compatibility

Theriac was called Corium from v0.5.0 and Strata before that. The dashboard, setup, built-in e-mails, public pages
and new authenticator entries use Theriac. Custom branding and authenticator entries already enrolled keep the names
set when they were created.

## Upgrading an existing installation

Follow the [upgrade steps](../README.md#upgrading) in the existing code checkout. Restart using the same instance
home, service account, and scheduled task or systemd unit. Existing configuration and history are loaded from that
instance home. For public pages previously copied into a drive, update those copies to pick up the stock Theriac branding.

These identifiers let existing installations upgrade in place.

| Item | Current Name |
| --- | --- |
| Entry point and instance config | `strata.py`, `strata.json` |
| Databases | `data/strata.db` (and `media.db` beside it) |
| Environment variables | `STRATA_HOME`, `STRATA_*` secrets in `data/.env` (e.g. `STRATA_SIGN_SECRET`) |
| HTTP headers | `X-Strata` (CSRF), `X-Strata-*` between Caddy, Transform, Media and the gate |
| Cookies | `strata_*` (sign-in, trust, gate), `dev_strata_*` |
| Folders on drives | `.strata-trash`, `.strata-versions`, `.strata-copy` |
| Caddy variables and meta tags | `strata_reason`, `strata_media_*` |
| Scheduled tasks / systemd units | `Strata`, `Strata <id>`, `Strata Tunnel`, `Strata <id> Anubis` / `strata`, `strata-*` |
| Pulse opt-out | `THERIAC_NO_USAGE=1` and the existing `CORIUM_NO_USAGE=1` and `DO_NOT_TRACK=1` all disable reporting |
| Pulse collector | The version 1 JSON schema still uses the `corium` key |
| Origin timing | The `corium-ttfb` metric keeps existing logs and integrations readable |
| Default alert address | The `corium@…` alias remains available for providers that authorize that address |
| Repository and updates | The GitHub repository is now `Sanedish/theriac`. Existing `Sanedish/corium` links redirect there. |
