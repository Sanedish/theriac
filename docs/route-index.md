# Theriac HTTP route index

Use this reference to review the authorization expected for each route in the current source checkout. The dashboard tables cover built-in handlers, including delegated design and media routes. The listener tables identify routes served outside the dashboard. Public mounts, reverse proxy paths, and third-party routes depend on the deployment.

## Dashboard authentication

- **Signed-in** means an active dashboard session for an eligible account. Members are subject to their account status, expiry, IP allowlist, session limits, and privacy acceptance. The dashboard admits administrative sessions from the local network or through the configured HTTPS dashboard origin.
- A capability in the tables is the requirement for a signed-in member, subject to handler-specific checks. Owner and administrator roles generally satisfy capability checks. **Admin** means a dashboard administrator or owner. **Owner** marks capabilities reserved to the owner among human accounts. Office moderation uses a separate administrative flag for non-owners.
- **Zone** means that members also need the appropriate grant at the affected logical and resolved storage paths. **Whole-drive zone** requires a grant rooted at the drive. Upload sessions and pending ZIP downloads have additional scope checks.
- Dashboard session writes generally require the same-origin CSRF checks and the `X-Strata: 1` header. The sign-in, setup, enrollment, and privacy forms have their own origin checks.
- Dashboard Bearer keys are instance-level credentials. They authenticate as `api:<name>`, are restricted to the local network outside the public dashboard host, and are exempt from the central account capability and zone checks. Handler-specific checks still apply. The optional CORS password has a separate identity and the central gate denies owner-only capabilities for that identity.
- A member authenticates through the dashboard sign-in flow and receives a session cookie. Theriac has no member-scoped Bearer key. An enrollment token is for account setup. See [auth.py](../auth.py), [accounts.py](../accounts.py), and [strata.py](../strata.py).

## Dashboard entry points

| Method | Path | Expected access | Purpose |
| --- | --- | --- | --- |
| GET | `/setup` | Loopback, uninitialized instance | Show first-run owner setup. |
| POST | `/setup` | Loopback, uninitialized instance, form origin check | Create the owner and configure its second factor. |
| GET | `/login` | Public | Show the sign-in form or redirect an existing session. |
| POST | `/login` | Form origin check and account credentials | Start second-factor authentication or use a remembered owner browser. |
| GET | `/login/2fa` | Pending authenticator sign-in cookie | Show authenticator or recovery code form. |
| POST | `/login/2fa` | Pending authenticator sign-in, valid code, form origin check | Finish authenticator or recovery code sign-in. |
| GET | `/login/otp` | Pending email sign-in cookie | Show email code form. |
| POST | `/login/otp` | Pending email sign-in, valid code, form origin check | Finish email code sign-in. |
| GET | `/signup` | Public, sign-up setting controls redirect | Redirect to enrollment or sign-in. |
| GET | `/register` | Public, sign-up setting controls redirect | Alias for the sign-up redirect. |
| GET | `/enroll` | Public with sign-ups enabled or an invitation parameter | Show enrollment or password reset form. |
| POST | `/enroll` | Form origin check and open sign-up or a valid enrollment token | Set up an account or complete a password reset. |
| GET | `/privacy` | Public | Show the privacy notice. |
| POST | `/privacy/accept` | Signed-in member or administrator, form origin check | Record acceptance and return to the dashboard. |
| POST | `/logout` | Signed-in session | Revoke the session and clear its cookie. |
| GET | `/login.html` | Public | Redirect to sign-in. |
| GET | `/login2fa.html` | Public | Redirect to sign-in. |
| GET | `/loginsetup.html` | Public | Redirect to sign-in. |
| GET | `/login/setup` | Public | Redirect to sign-in. |
| GET | `/robots.txt` | Public | Send the dashboard crawler exclusion policy. |
| GET | `/styles.css`, `/themes.css`, `/auth.css`, `/favicon.ico`, `/login.js`, `/boot.js`, `/custom.css`, `/brand.png`, `/fonts/archivo-latin.woff2`, `/fonts/inter-latin.woff2` | Public, asset must exist | Serve the assets available before sign-in. |
| GET | `/`, `/{dashboard-page}`, `/{static-asset}`, `/_bundle/{bundle}` | Signed-in | Serve the dashboard shell and protected static files or bundles. |
| OPTIONS | `/api/{path}` | Public when the CORS password is configured | Return preflight policy. The actual request has its own access checks. |

The dashboard returns 405 for DELETE. Resource deletions in the tables are POST operations. The privacy guard references `/api/privacy/accept`, but the acceptance handler is the form route `/privacy/accept`.

## Account, team, and office

| Method | Path | Expected access | Purpose |
| --- | --- | --- | --- |
| GET | `/api/me` | account.self | Return the current identity, capabilities and dashboard settings. |
| GET | `/api/instance` | account.self | Return instance metadata. |
| GET | `/api/prefs` | account.self | Read the account's dashboard preferences. |
| POST | `/api/prefs` | account.self, session | Save the account's dashboard preferences. |
| POST | `/api/password` | account.self, current password | Change the password and revoke existing sessions. |
| GET | `/api/avatar` | account.self, target visibility check | Read an avatar. Colleague and team-management access is checked separately. |
| POST | `/api/account/avatar` | account.self, session | Upload and re-encode the account's avatar. |
| POST | `/api/account/avatar/delete` | account.self | Clear the account's avatar. |
| POST | `/api/account/email/begin` | account.self, current password | Send an email verification code for an address change. |
| POST | `/api/account/email/verify` | account.self, valid code | Complete the email address change. |
| GET | `/api/audit` | account.self | Read own account activity, with broader visibility for audit readers. |
| POST | `/api/audit/events` | audit.read | Record permitted dashboard interaction events. |
| POST | `/api/presence` | account.self, session to record presence | Record an account presence heartbeat. |
| GET | `/api/accounts` | accounts.manage (owner) | List accounts, invites, roles, grants, and storage zones. |
| POST | `/api/accounts/invite` | accounts.manage (owner), actor restrictions | Issue an enrollment invitation. |
| POST | `/api/accounts/create` | accounts.manage (owner), actor restrictions | Issue an enrollment invitation through the create alias. |
| POST | `/api/accounts/administrative` | accounts.manage (owner) | Set another account's office administrative flag. |
| POST | `/api/accounts/permissions` | accounts.manage (owner), target restrictions | Update an account's role or permission grants. |
| POST | `/api/accounts/status` | accounts.manage (owner), target restrictions | Change whether an account is active. |
| POST | `/api/accounts/sessions/revoke` | accounts.manage (owner) | Revoke a target account's sessions. |
| POST | `/api/accounts/password-reset` | accounts.manage (owner), target restrictions | Issue a password-reset enrollment link. |
| POST | `/api/accounts/delete` | accounts.manage (owner), target restrictions | Delete an account. |
| POST | `/api/accounts/zone` | accounts.manage (owner) | Grant access to a storage zone. |
| POST | `/api/accounts/zone/update` | accounts.manage (owner) | Update an existing storage-zone grant. |
| POST | `/api/accounts/zone/delete` | accounts.manage (owner) | Remove a storage-zone grant. |
| POST | `/api/accounts/constraints` | accounts.manage (owner) | Update account expiry, IP restrictions, or session limits. |
| POST | `/api/accounts/avatar/delete` | accounts.manage (owner), target restrictions | Clear another account's avatar. |
| GET | `/api/settings/signups` | accounts.manage (owner) | Read public sign-up policy and whether the environment locks it. |
| POST | `/api/settings/signups` | accounts.manage (owner) | Update the public sign-up policy. |
| POST | `/api/2fa/begin` | Owner session | Start authenticator enrollment and return setup details. |
| POST | `/api/2fa/enable` | Owner session, pending enrollment and valid authenticator code | Enable authenticator sign-in and issue recovery codes. |
| POST | `/api/2fa/disable` | Owner session, valid authenticator or recovery code | Disable authenticator sign-in when owner email sign-in is available. |
| POST | `/api/2fa/recovery` | Owner session, valid authenticator or recovery code | Replace recovery codes. |
| GET | `/api/office` | office.view | Read office members, presence and office state. |
| GET | `/api/office/board` | office.view | Read noticeboard posts. |
| GET | `/api/office/notes` | office.view, target visibility check | Read notes on a colleague's profile. |
| POST | `/api/office/profile` | account.self | Update own office profile. |
| POST | `/api/office/seen` | office.view | Mark office content as seen. |
| POST | `/api/office/post` | office.post for a board post, office.notes for a profile note | Create a post or note in an allowed destination. |
| POST | `/api/office/post/edit` | office.view, author or moderation check | Edit office content. |
| POST | `/api/office/post/delete` | office.view, author or moderation check | Delete office content. |
| POST | `/api/office/post/pin` | office.admin | Change a noticeboard post's pinned state. |
| POST | `/api/office/member` | office.admin | Manage an account's office membership. |

## Traffic, logs, and system

| Method | Path | Expected access | Purpose |
| --- | --- | --- | --- |
| GET | `/api/live` | analytics.read, analytics.visitors for recent request details | Return live traffic, probes and status counters. |
| GET | `/api/stats` | analytics.read | Return aggregated traffic statistics. |
| GET | `/api/stats/progress` | analytics.read, request owner | Return progress for a tracked analytics query. |
| GET | `/api/insights` | analytics.read | Return traffic insights. |
| GET | `/api/requests` | analytics.visitors | List request-level access data. |
| GET | `/api/ip` | analytics.visitors | Look up activity associated with an IP. |
| GET | `/api/history` | analytics.read | Return historical traffic totals. |
| GET | `/api/edge` | analytics.read | Return edge and cache statistics. |
| GET | `/api/compression` | analytics.read | Return compression statistics and status. |
| GET | `/api/logs` | logs.access for access, audit.read for activity, logs.runtime otherwise | Read the selected log source. |
| GET | `/api/system` | system.read | Read system and database status. |
| GET | `/api/system/health` | system.read | Read admin health and check results. |
| POST | `/api/system/check-release` | Admin session | Refresh the configured GitHub release check. |
| POST | `/api/system/check-vulnerabilities` | Admin session | Run a software dependency check against OSV. |
| POST | `/api/system/check-integrity` | Admin session | Check files against the instance integrity baseline. |
| POST | `/api/system/optimize` | system.optimize | Run SQLite optimization, analysis, and checkpoint. |
| POST | `/api/settings/retention` | system.retention | Change raw and aggregated traffic retention. |
| POST | `/api/compress/run` | system.compression | Schedule a compression scan. |
| GET | `/api/backup` | system.backup (owner) | Stream an instance backup ZIP. |
| POST | `/api/backup/restore` | system.backup (owner) | Restore an uploaded instance backup ZIP. |
| GET | `/api/automation` | Admin session | Read delivery settings and history. |
| POST | `/api/automation/destination` | Admin session | Configure the delivery destination and retry policy. |
| POST | `/api/automation/retry` | Admin session | Retry a delivery. |
| GET | `/api/branding` | Admin | Read dashboard branding. |
| POST | `/api/branding` | Admin | Save dashboard branding. |
| GET | `/api/settings/audio-player` | Admin | Read audio player settings. |
| POST | `/api/settings/audio-player` | Admin | Change automatic lyrics settings. |
| POST | `/api/settings/links` | system.settings | Change share-link defaults. |
| POST | `/api/settings/smartsort` | system.settings | Change SmartSort settings and home folder. |
| POST | `/api/settings/upload` | system.settings | Change upload tuning and version retention. |

## Alerts, email, and webhooks

| Method | Path | Expected access | Purpose |
| --- | --- | --- | --- |
| GET | `/api/alerts` | alerts.read | Query alerts. |
| POST | `/api/alerts/ack` | alerts.ack | Acknowledge selected alerts or all alerts. |
| POST | `/api/alerts/silence` | alerts.config | Silence or restore an alert key. |
| POST | `/api/alerts/config` | alerts.config, or mail.manage (owner) for provider, sender, or webhook changes | Update alert policy and delivery settings. |
| POST | `/api/alerts/test` | alerts.config | Send an alert delivery test. |
| GET | `/api/emails` | mail.manage (owner) | Read email templates and email settings. |
| POST | `/api/emails/preview` | mail.manage (owner) | Render an email template preview. |
| POST | `/api/emails/save` | mail.manage (owner) | Save a template override. |
| POST | `/api/emails/reset` | mail.manage (owner) | Reset a template to its default. |
| POST | `/api/emails/test` | mail.manage (owner) | Send a test email. |
| GET | `/api/webhooks` | mail.manage (owner) | Read webhook configuration and status. |
| POST | `/api/webhooks/add` | mail.manage (owner) | Add a webhook destination. |
| POST | `/api/webhooks/remove` | mail.manage (owner) | Remove a webhook destination. |
| POST | `/api/webhooks/save` | mail.manage (owner) | Save webhook template settings. |
| POST | `/api/webhooks/reset` | mail.manage (owner) | Restore the default webhook template. |
| POST | `/api/webhooks/preview` | mail.manage (owner) | Render a webhook message preview. |
| POST | `/api/webhooks/test` | mail.manage (owner) | Send a webhook test message. |
| POST | `/api/webhooks/board` | mail.manage (owner) | Post or update the webhook board. |
| POST | `/api/webhooks/deploy` | mail.manage (owner) | Save the template and update the board or post a confirmation. |

## Files, uploads, and storage analysis

| Method | Path | Expected access | Purpose |
| --- | --- | --- | --- |
| GET | `/api/drives` | files.any | List assigned drives or all drives for a privileged account. |
| GET | `/api/jobs` | files.any | List background file jobs with account scoping. |
| GET | `/api/files` | files.read, zone | List and filter directory contents. |
| GET | `/api/files/tree` | files.read, zone | List child directories. |
| GET | `/api/files/recent` | files.read, whole-drive zone | List recently changed files. |
| GET | `/api/files/search` | files.read, zone | Search within a directory scope. |
| GET | `/api/files/info` | files.read, zone | Read file details and scoped duplicate information. |
| GET | `/api/files/versions` | files.read, zone | List file versions. |
| GET | `/api/files/text` | files.read, zone | Read a text file. |
| GET | `/api/files/raw` | files.read, or files.download for download=1, zone | Stream the file or selected version. |
| GET | `/api/files/preview` | files.read, zone | Serve a file preview. |
| GET | `/api/files/thumb` | files.read, zone | Serve a thumbnail. |
| GET | `/api/files/trash` | files.read, whole-drive zone | List trashed items and CDN purge status. |
| POST | `/api/files/mkdir` | files.mkdir, zone | Create a directory. |
| POST | `/api/files/rename` | files.rename, source and destination zones, serving.rules for optional redirect | Rename a file or directory. |
| POST | `/api/files/delete` | files.delete, zones | Move selected items to trash. |
| POST | `/api/files/restore` | files.restore, whole-drive zone | Restore items from trash. |
| POST | `/api/files/empty-trash` | files.purge, whole-drive zone | Permanently empty drive trash. |
| POST | `/api/files/trash/delete` | files.purge, whole-drive zone | Permanently delete selected trash items. |
| POST | `/api/files/copy` | files.copy, destination zone with files.copy and source zones with files.read | Queue a copy operation. |
| POST | `/api/files/move` | files.move, source and destination zones | Queue a move operation. |
| POST | `/api/files/text` | files.edit, zone | Write a text file. |
| POST | `/api/files/version/restore` | files.edit, zone | Restore a previous file version. |
| POST | `/api/files/version/delete` | files.purge, zone | Permanently remove a stored version. |
| POST | `/api/files/hash` | files.read, zone | Compute a file hash. |
| POST | `/api/files/zip` | files.download, zones | Prepare a ZIP download for selected items. |
| GET | `/api/files/zip/{token}` | files.download, valid ZIP token and scoped files | Stream the prepared archive. |
| POST | `/api/files/purge` | files.purge, zones | Purge selected files from the CDN cache. |
| GET | `/api/uploads` | files.upload, account-scoped | List the account's resumable uploads. |
| POST | `/api/upload/init` | files.upload, zone | Start a resumable upload. |
| POST | `/api/upload/check` | files.upload, zones | Check upload paths for conflicts. |
| POST | `/api/upload/url` | files.upload, destination zone | Import a file from a URL. |
| PUT | `/api/files/upload` | files.upload, zone | Upload a file in a single request. |
| PUT | `/api/upload/{id}/{chunk}` | files.upload, owned upload and destination zone | Write a chunk to a resumable upload. |
| POST | `/api/upload/{id}/complete` | files.upload, owned upload and destination zone | Finalize a resumable upload. |
| POST | `/api/upload/{id}/abort` | files.upload, owned upload and destination zone | Cancel a resumable upload. |
| GET | `/api/analyze/overview` | files.analyze, whole-drive zone | Return drive analysis totals. |
| GET | `/api/analyze/tree` | files.analyze, whole-drive zone | Return the storage usage tree. |
| GET | `/api/analyze/dupes` | files.analyze, whole-drive zone | List duplicate file groups. |
| GET | `/api/analyze/list` | files.analyze, whole-drive zone | List files from the analysis index. |
| GET | `/api/analyze/find` | files.analyze, whole-drive zone | Find matching files in the analysis index. |
| GET | `/api/analyze/growth` | files.analyze, whole-drive zone | Return storage growth history. |
| GET | `/api/analyze/folders` | files.analyze and analytics.read, whole-drive zone | Rank folders by traffic. |

## Serving and network configuration

| Method | Path | Expected access | Purpose |
| --- | --- | --- | --- |
| GET | `/api/serving` | serving.read or files.share | Read serving configuration or scoped share links. |
| GET | `/api/serving/test` | serving.read | Simulate serving rules for a request. |
| GET | `/api/serving/history/{id}` | serving.read | Read a stored configuration revision. |
| GET | `/api/fs` | serving.drives | Browse directories for a mount configuration. |
| POST | `/api/serving/maintenance` | serving.drives | Preview or change drive maintenance mode. |
| POST | `/api/serving/mount` | serving.drives | Preview, add, or update a mount. |
| POST | `/api/serving/mount/delete` | serving.drives | Remove a mount. |
| POST | `/api/serving/rule` | serving.rules | Preview, add, or update a serving rule. |
| POST | `/api/serving/rule/delete` | serving.rules | Delete a serving rule. |
| POST | `/api/serving/rule/move` | serving.rules | Reorder a serving rule. |
| POST | `/api/serving/bl` | serving.blacklist | Add or update a blocklist entry. |
| POST | `/api/serving/bl/bulk` | serving.blacklist | Apply blocklist changes in bulk. |
| POST | `/api/serving/bl/delete` | serving.blacklist | Delete a blocklist entry. |
| POST | `/api/serving/bl/toggle` | serving.blacklist | Enable or disable a blocklist entry. |
| POST | `/api/serving/link` | files.share, zone, ownership check for edits, serving.links for external destinations | Create or update a share link. |
| POST | `/api/serving/link/delete` | files.share, creator or link administrator | Remove a share link. |
| POST | `/api/serving/link/alias` | files.share, creator or link administrator, share zone for members without link administration | Create another link to the same target. |
| POST | `/api/serving/sign` | files.share, zone | Generate an expiring signed URL. |
| POST | `/api/serving/site` | serving.site | Preview or change site settings. |
| POST | `/api/serving/rollback` | serving.apply | Restore a previous serving configuration. |
| POST | `/api/serving/apply` | serving.apply | Render and apply the current serving configuration. |
| GET | `/api/cloudflare` | network.read | Read Cloudflare integration and cache status. |
| POST | `/api/cloudflare/sync` | cdn.manage | Schedule Cloudflare rule synchronization. |
| POST | `/api/cloudflare/settings` | cdn.manage | Change Cloudflare automation settings. |
| POST | `/api/cloudflare/purge` | cdn.manage | Purge selected URLs from CDN cache. |
| POST | `/api/cloudflare/purge-all` | cdn.manage | Purge the CDN zone cache. |
| POST | `/api/cloudflare/purge-retry` | cdn.manage | Retry queued CDN purges. |
| GET | `/api/network/status` | network.read | Read network and tunnel status. |
| GET | `/api/network/settings` | network.read | Read Cloudflare zone settings. |
| POST | `/api/network/setting` | network.zone | Update a Cloudflare zone setting. |
| GET | `/api/network/dns` | network.read | List zone DNS records. |
| POST | `/api/network/dns` | network.dns | Add or update a DNS record. |
| POST | `/api/network/dns/delete` | network.dns | Delete a DNS record. |
| GET | `/api/network/ingress` | network.read | Read tunnel ingress configuration. |
| POST | `/api/network/ingress/add` | network.ingress | Add a tunnel ingress rule. |
| POST | `/api/network/ingress/delete` | network.ingress | Delete a tunnel ingress rule. |
| POST | `/api/network/ingress/move` | network.ingress | Reorder a tunnel ingress rule. |
| POST | `/api/network/ingress/test` | network.ingress | Check an ingress URL. |
| GET | `/api/network/listening` | network.read | List listening ports and reserved ports. |
| POST | `/api/network/restart` | network.tunnel | Restart the tunnel service. |
| POST | `/api/network/expose` | network.expose | Configure exposure for a local service. |
| POST | `/api/settings/autoban` | security.autoban | Change automatic ban thresholds and duration. |
| GET | `/api/bots` | security.bots (owner) | Read Anubis configuration and status. |
| POST | `/api/settings/bots` | security.bots (owner) | Save bot-protection settings. |
| POST | `/api/bots/install` | security.bots (owner) | Install Anubis. |
| POST | `/api/bots/setup` | security.bots (owner) | Set up and activate bot protection. |
| POST | `/api/bots/task` | security.bots (owner) | Install the Anubis startup task. |
| POST | `/api/bots/task/remove` | security.bots (owner) | Remove the Anubis startup task. |
| POST | `/api/bots/restart` | security.bots (owner) | Restart Anubis. |
| POST | `/api/bots/stop` | security.bots (owner) | Stop Anubis. |
| POST | `/api/bots/auto-downloads` | security.bots (owner) | Change whether the automatic challenge covers direct downloads. |
| POST | `/api/bots/under-attack` | security.bots (owner) | Enable or disable temporary stricter bot protection. |

## Media, code editor, and design

| Method | Path | Expected access | Purpose |
| --- | --- | --- | --- |
| GET | `/api/media/status` | media.read | Read media service health and queue status. |
| GET | `/api/media/policy` | media.read | Read the media policy. |
| GET | `/api/media/holds` | media.read, media enabled | List media scan verdicts. |
| GET | `/api/media/events` | media.read, media enabled | List media service events. |
| GET | `/api/media/jobs` | media.read, media enabled | List media jobs. |
| POST | `/api/media/settings` | media.manage | Change media settings. |
| POST | `/api/media/hold` | media.manage, media enabled | Put a file under a media hold. |
| POST | `/api/media/release` | media.manage, media enabled | Release a held file. |
| POST | `/api/media/rescan` | media.manage, media enabled | Queue a file rescan. |
| POST | `/api/media/retry` | media.manage, media enabled | Retry failed media jobs. |
| POST | `/api/media/breaker` | media.manage, media enabled | Set the media service circuit breaker. |
| GET | `/api/ide/tree` | code.read | List permitted editor files. |
| GET | `/api/ide/read` | code.read | Read a permitted editor file. |
| POST | `/api/ide/save` | code.write (owner) | Write a permitted editor file. |
| GET | `/api/design` | Admin session | Read design editor and project state. |
| GET | `/api/design/revision` | Admin session | Read a design revision. |
| GET | `/api/design/asset` | Admin session, editor installed and verified | Serve an editor asset. |
| POST | `/api/design/install` | Admin session | Install the optional design editor. |
| POST | `/api/design/uninstall` | Admin session | Uninstall the optional design editor. |
| POST | `/api/design/save` | Admin session | Save a design draft. |
| POST | `/api/design/publish` | Admin session | Publish a design revision. |
| POST | `/api/design/preview-login` | Admin session | Render a login design preview. |
| POST | `/api/design/import-html` | Admin session | Import supported HTML into editor nodes. |
| POST | `/api/design/render` | Admin session | Render a design project. |

## Auxiliary listeners

Loopback describes the direct connection to the listener. A reverse proxy can make a public request subject to additional checks before forwarding it. The feed token, media administration token, and service gate session are separate credential types.

| Listener | Method | Path | Expected access | Purpose |
| --- | --- | --- | --- | --- |
| [Telemetry feed](../feed.py) | GET | `/feed/stats` | Loopback and feed Bearer token | Read redacted aggregate statistics. |
| Telemetry feed | GET | `/feed/live` | Loopback and feed Bearer token | Read redacted live statistics. |
| [Public telemetry](../telemetry/telemetry.py) | GET, HEAD | `/`, `/favicon.ico`, `/robots.txt`, `/{built-asset}` | Public when published | Serve the telemetry site and its generated assets. |
| Public telemetry | GET, HEAD | `/api/stats` | Public when published | Return redacted aggregate statistics. |
| Public telemetry | GET, HEAD | `/api/live` | Public when published | Return redacted live statistics. |
| [Service sign-in gate](../gate.py) | GET | `/__strata_gate/check` | Loopback with a configured gate mount and host, valid service session to pass | Authorize a proxied request. |
| Service sign-in gate | GET, HEAD | `{mount-prefix}/__strata_gate/login` | Proxied request for a configured gate mount and host | Serve the sign-in form or redirect an existing service session. |
| Service sign-in gate | POST | `{mount-prefix}/__strata_gate/login` | Gate context, valid service credentials and CSRF, authenticator code if configured | Establish a service-specific session. |
| Service sign-in gate | GET, HEAD | `{mount-prefix}/__strata_gate/logout` | Proxied request for a configured gate mount and host | Serve the service sign-out form. |
| Service sign-in gate | POST | `{mount-prefix}/__strata_gate/logout` | Gate context and valid CSRF | End the presented service session. |
| [Transform](../transform/transform.py) | GET, HEAD | `/_gate` | Loopback and valid signed URL in forwarded request context | Validate a signed link. |
| Transform | GET, HEAD | `/{mount-relative-path}` | Loopback and configured mount context | Deliver content, versions, image transforms, link previews, or lyrics. |
| [Media service](../media/media.py) | GET, HEAD | `/_stats` | Loopback | Read media service statistics as JSON. |
| Media service | GET, HEAD | `/_metrics` | Loopback | Read Prometheus-format media metrics. |
| Media service | GET, HEAD | `/_scan` | Loopback and configured mount context | Check whether the requested file can be served under the scanning policy. |
| Media service | GET, HEAD | `/_gate` | Loopback and valid signed URL in forwarded request context | Validate a signed link. |
| Media service | GET, HEAD | `/{mount-relative-path}` | Loopback and configured mount context | Deliver media and versions or return a negotiated output. |
| Media service | POST | `/_admin/breaker` | Loopback and media administration token | Change circuit breaker state. |

## Deployment-generated routes

[The Caddy generator](../rules.py) combines configured hostnames, mount prefixes, rule patterns, and share codes. Review the deployed Caddy configuration for the concrete paths and the order of access checks.

| Method | Path | Expected access | Purpose |
| --- | --- | --- | --- |
| GET, HEAD | `{file-mount-prefix}/{path}` | Per-site and per-path serving policy | Deliver files, galleries, versions, or previews. |
| GET, HEAD | `/` on a configured page mount | Per-site and per-path serving policy | Serve the configured landing page. |
| Any matched method | `{service-mount-prefix}/{path}` | Per-path public exceptions or service sign-in if configured, plus upstream access policy | Forward to the configured upstream. |
| Any matched method | `{share-prefix}{code}` | Generated link and serving policy | Redirect to an external destination or rewrite to a file target. |
| Any matched method | `/.within.website/*` | When bot protection is enabled for the host | Forward to Anubis for challenge handling. |
| GET, HEAD | `{error-assets-prefix}/{path}` | When configured | Serve custom error-page assets. |

The dashboard can also merge site-local GET and POST registrations and capabilities through the optional `local` module. This index covers the built-in handlers and route families from source. Deployed hostnames, upstream applications, and proxy configuration require a separate inventory from the running instance.
