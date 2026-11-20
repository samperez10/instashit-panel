# InstaBox Panel

A private multi-account management panel for InstaBox, built on Cloudflare Workers with a real interactive web terminal.

> **English fork.** This repository is the English edition of [InstaBoxPanel](https://github.com/meicuode/InstaBoxPanel), which is released under the MIT license. Product names, commands, environment variables, paths and APIs are unchanged; the documentation and interface text are in English. Deployment is unchanged from the original project: follow the steps below, and links to the upstream repository in this document still point to the original project.

What this fork changes:

- Every interface string, API error, Telegram reply and document is in English.
- Keepalive uses official activity leases and can rotate before the free-plan run cap; the keepalive dialog and machine row show lease state and remaining run time.
- The Telegram webhook bot gains a command menu, `copy_text` buttons, `/wake`, `/keepalive`, `/release` and `/activity`, while keeping confirmation and deduplication.
- File management, port forwarding, remote desktop and snapshot APIs are unchanged.

## Features

- File management: directory browsing, text preview, raw file download, new folders, rename and confirmed delete; multi-file upload into a chosen directory with progress, cancel and per-file overwrite confirmation. Large files are chunked automatically and verified and merged on the machine, with resumable uploads after a refresh and cleanup of temporary chunks. One file can be up to 20 GiB. See [File management](docs/FILE_MANAGEMENT.md).
- Port forwarding: view public ports and HTTPS addresses per machine, publish a new port, rename it, copy the address and confirm cancellation; switch the acting account when several accounts can reach the machine.
- Add multiple accounts, set aliases, enable and disable sync, replace or remove the key for an account; duplicate identities are collapsed.
- Read machines with full pagination and merge the same machine when several accounts can see it.
- Refresh every 10 seconds; polling pauses in background tabs and backs off to at most 60 seconds after failures.
- Confirmed suspend, resume, start and stop; idempotent requests, task progress and an operation log persisted in D1.
- xterm.js terminal: ANSI colors, Unicode, control keys, window resizing, copy and paste, font size, in-page maximize and manual reconnect.
- Non-modal floating terminal: drag the title bar to move, resize from any corner, maximize within the page, minimize and close after a delay. Several machine terminals can stay open while you use the page behind them.
- Remote desktop: noVNC view, manual takeover and hand-back to the AI, resolution selection, operation log, zoom, maximize and reconnect; shares an eight-window quota with terminals.
- Snapshot management: browse by machine or account, create a full or system-disk-only snapshot and delete after confirming the name; save progress and offline retry requests are persisted in D1.
- Menu routing: all machines, individual accounts, the snapshot library, the activity log and Telegram have direct URLs; refresh and browser back/forward restore the page. The footer links to the upstream repository and InstaBox.
- Every-minute keepalive: off per machine by default; renews an official activity lease every minute so the platform's 30-minute idle pause does not apply. Choose all day or up to five daily windows, including cross-midnight ranges and timezones; optional rotation before the free-plan run cap; auto-resume for machines paused or stopped by hand.
- Private Telegram bot: query accounts, machines and status; resume, suspend, wake and manage keepalive; drop a lease. Offline alerts are off by default and deduplicated per offline event.
- Creates its tables automatically once D1 is bound; set the administrator account and password on first visit, then protect the management API and terminal with the built-in login.
- Salted password hashing; API keys are stored with AES-256-GCM and the login cookie is HttpOnly.
- A dark interface by default, with light and system themes; the choice is stored locally and applied before first paint. Geist and Geist Mono are served from the project, and a mobile bottom bar keeps machines, snapshots, activity and Telegram one tap away.
- Desktop and mobile interfaces, a local demo, and backend and browser tests.

## Local preview

Node.js 22.12 or later is required.

~~~sh
npm ci
npm run dev
~~~

Open http://127.0.0.1:5173.

This is an explicit **demo mode** and does not connect to real accounts or machines. The first visit shows the administrator setup page; use a sample password of at least 12 characters. Demo login details and machine data live only in the current page's memory and reset on refresh; production stores them in D1. The demo account form accepts **ibk_demo_example**; use **ibk_demo_error** to see the expired-account state. The demo terminal only simulates help, ls, pwd, clear and some control keys; it does not run local or remote commands.

Production builds do not include the demo endpoints. A real connection requires an HTTPS address on Cloudflare; workers.dev works directly. The project ships no real API key, administrator password, Cloudflare credential or public deployment address.

On Windows PowerShell, if npm.ps1 is blocked, use npm.cmd / npx.cmd instead.

## Theme and interface

Dark is the default. The theme button in the topbar cycles **dark → light → system** on both desktop and mobile. The choice is stored in `localStorage` as `instabox-theme` and applied by an inline script in `index.html` before the first paint, so the page never flashes the wrong theme. System mode follows `prefers-color-scheme`, including live changes while the panel is open.

The visual layer is intentionally inspired by the Enzonic panel:

- dark: warm near-black background `#0b0906`, surfaces `#17120c`, text `#f6f1e7`, lime accent `#b2ff00`
- light: cream background `#efe8db`, surfaces `#fbf8f0`, ink `#17130d`, olive-lime text `#3b6300`
- Geist and Geist Mono are served locally from `public/fonts` under the SIL Open Font License (`public/fonts/OFL.txt`)
- cards use 18–24 px radii, pill filters and compact mono data labels; the header carries a thin aurora line and a soft purple/amber glow
- the mobile bottom bar keeps Machines, Snapshots, Activity and Telegram one tap away, all as real routes; the theme control stays in the topbar

`src/client/styles.css` keeps the original layout rules. `src/client/theme.css` overrides surfaces, color, borders, radii and typography; `src/client/files.css` carries the same tokens because it is a lazy-loaded chunk. The theme is purely presentational and does not change the InstaBox API, keepalive behavior or machine controls. It adds no build step, binding, secret or migration: `npm run build` copies the fonts from `public/fonts` into the Worker assets and `npx wrangler deploy` publishes them like any other static file. The existing Workers Builds deploy command and the local `npm run deploy` (which runs `npm run build && wrangler deploy`) stay the same.

## Deployment

Recommended flow: **create or reuse the D1 database → set its name and ID in `wrangler.jsonc` → deploy the Worker → open the site and create the administrator → add an InstaBox account**. This fork already declares `instashit-db` with binding `DB`; replace both values if you point it at a different database.

The D1 name and ID are declared in `wrangler.jsonc` so CLI deploys reuse the binding. No manual SQL, administrator password or encryption key is needed.

Keepalive and Telegram also need only the `DB` binding; you do not need `AUTOMATION_SECRET` or a manually generated encryption key. The backend key is generated by the program and stored in D1. Keepalive and offline alerts additionally require the scheduled trigger to fire normally.

### 1. Deploy the Worker

Deploy from the Cloudflare dashboard:

1. Commit and push the complete source of this project to your own Git repository, for example GitHub. The repository must contain `package.json`, `package-lock.json`, `wrangler.jsonc`, `index.html`, the TypeScript/Vite configuration and the source directories such as `src/`, `migrations/`, `tools/` and `tests/`; uploading only the README is not enough. `node_modules/`, `dist/` and local databases do not need to be uploaded.
2. In the Cloudflare console, open **Workers & Pages**, create a Worker, connect the repository and deploy with **Workers Builds**.
3. Select the project root that contains `package.json` and `wrangler.jsonc`, then fill in the build settings:

   | Setting | Value |
   | --- | --- |
   | Worker name | `instabox-panel`, matching `name` in `wrangler.jsonc` |
   | Root directory | The directory containing `package.json`; use the default repository root when the source is at the top level |
   | Build command | `npm run build` |
   | Deploy command | `npx wrangler deploy` |

4. Complete the first deployment. `workers.dev` is enabled by default, so you can use the HTTPS address Cloudflare assigns, or bind your own domain later.

You can also deploy from the local project directory. The D1 binding in `wrangler.jsonc` is deployed with it:

~~~sh
npm ci
npx wrangler login
npm run deploy
~~~

If the build reports `ENOENT: Could not read package.json`, check whether the repository, branch and commit used by that build contain the source:

- GitHub only has the README: commit and push the local source, then build the latest commit that contains it. Files kept only on your computer are not uploaded to GitHub.
- `package.json` is in a subdirectory, for example `InstaBoxPanel/package.json`: set the Cloudflare build root to `InstaBoxPanel` and keep the build and deploy commands unchanged.
- `package.json` is already at the repository root: use the default repository root and confirm that Cloudflare builds the branch and commit containing it.

### 2. Configure the database

1. Create the D1 database on the Cloudflare **D1** page, or confirm that `instashit-db` already exists in the same account.
2. Open `wrangler.jsonc` and check the `d1_databases` block: `binding` must be `DB`, and `database_name` / `database_id` must match your database. This fork is already set to `instashit-db` and `3d78984b-e0f5-4aed-aee5-b360dca1d9d0`; replace both if you use another database.
3. Deploy. `wrangler deploy` creates or updates the `DB` binding from that block.
4. If you deploy through a dashboard configuration that cannot read the file, add the binding manually under **Workers & Pages → the Worker → Bindings → Add binding → D1 database**, variable name `DB`.
5. Open the Worker's HTTPS address. If it previously reported that no database was bound, click "Retry connection" on the page.

If the form shows a binding name such as `my-bindings`, that is the **binding name** field, not a database selection; replace it with `DB`. If you started from **D1 → your database → Bindings**, the database is already fixed by the page you are on, so only the Worker and the binding name need to be chosen. If you started from the Worker and the database dropdown is empty, confirm that the D1 database is in the same Cloudflare account (check the account selector), allow a minute for a newly created database to appear, and refresh. A Pages project uses Pages → Settings → Functions → D1 database bindings instead; this project is a Worker.

### Deploying from the CLI without losing the D1 binding

`wrangler deploy` sends the local configuration and can remove a dashboard-created D1 binding. This repository therefore declares the binding in `wrangler.jsonc`:

```jsonc
"d1_databases": [
  {
    "binding": "DB",
    "database_name": "instashit-db",
    "database_id": "3d78984b-e0f5-4aed-aee5-b360dca1d9d0"
  }
]
```

If you use a different database, replace both values. If Wrangler still shows `d1_databases` with a minus sign, you are deploying a config that does not contain this block; stop and compare the files before confirming.

`DB` is a **D1 resource binding**, not an ordinary text environment variable and not the database's own name. The Cloudflare **Create database** form only asks for the database name, which can be anything (for example `instabox-panel-db`, and it may reject very short names such as `DB`). The value **`DB`** is required later in the Worker's **Bindings → D1 database → Variable name** field; select the database you created there. A normal deployment does not require editing `wrangler.d1.jsonc`; that file exists only for the optional manual migration commands.

The main configuration declares D1 explicitly and uses `keep_bindings: ["secret_text", "secret_key"]` to preserve dashboard-managed secrets. The field is passed through Wrangler's `unsafe.metadata`; rerun `npm run worker:check` after upgrading Wrangler.

### 3. First-time setup and use

The first visit initializes the `insb_` tables automatically and opens the "Set administrator account" page. Enter an account name and a password of at least 12 characters; after confirmation you go straight into the panel. The setup entry closes permanently after the first successful setup, and later visits use the same account and password. There is no default account or password, and no Cloudflare Access or extra encryption environment variable is required.

The first person to submit the setup form successfully becomes the administrator. Complete your own setup before sharing the address. Store the password in a password manager.

Add an InstaBox account in the panel. For each account, create a dedicated key under the official Profile → API keys and grant **machines:write**, which already includes read access. `machines:delete` is not needed.

Adding an account validates the identity and read access with `/v1/me` and the full machine list. Insufficient write permission fails when you control a machine or open a terminal; the panel does not test permissions by trying to suspend a machine. The official machine write permission also covers command execution and terminals.

If you want additional protection, you can configure Cloudflare Access on the domain in Zero Trust as an extra gate in front of the built-in login. The program no longer requires an Access team domain, AUD or allowed email list.

## Automatic initialization and shared D1

The login page requests /api/session, and the setup and login submissions also check the tables. When a query explicitly reports `no such table: insb_…`, the program runs the initialization SQL bundled with the Worker and then continues with the request. Not every database error means the schema is missing: a missing binding, a corrupt database or incompatible SQL returns its normal error.

Tables and indexes are created with IF NOT EXISTS inside a D1 transaction batch, so concurrent visits cannot create multiple administrators or overwrite existing data. Missing non-administrator tables can be recreated, but lost data is not restored and passwords are not reset.

| Table | Contents |
| --- | --- |
| insb_accounts | InstaBox accounts and encrypted credentials |
| insb_actions | Machine operations and audit records |
| insb_action_sources | Operation source for Web and Telegram rows; older keepalive rows keep their legacy source |
| insb_admin | The single administrator, password hash and encrypted data key |
| insb_sessions | Login session hashes, session-wrapped data keys and expiry |
| insb_login_limits | Login request rate limiting |
| insb_d1_migrations | Migration records for this project |
| insb_keepalive | Per-machine keepalive mode, time windows and the latest check result |
| insb_keepalive_settings | Global lease length, lease name, rotation and auto-resume settings |
| insb_keepalive_runtime | Per-machine lease expiry, last result kind, remaining run time and cooldown |
| insb_scheduler | Scheduled task runs and the concurrency lock |
| insb_automation | The encrypted data key used by automation |
| insb_automation_keys | The auto-generated backend decryption key stored in D1 |
| insb_telegram | Encrypted bot token, authorized private chat and notification settings |
| insb_telegram_updates | Telegram update deduplication and retry records |
| insb_telegram_buttons | Short IDs for Telegram buttons, their command, idempotent request and 7-day expiry |
| insb_machine_watch | Offline alert state and pending messages |
| insb_snapshot_requests | Snapshot create/delete requests, idempotency keys, save progress and unconfirmed results |

Every explicit index also carries the `insb_` prefix. The initialization script touches only these tables and indexes, never another application's `accounts`, `actions` or `d1_migrations`. On a shared D1 database the prefix provides naming isolation; applications sharing the database still have read and write access to the whole database.

You do not need to run migrations manually. The optional `npm run db:local` / `npm run db:remote` commands are for maintenance and use the separate `wrangler.d1.jsonc`; before running them, change its `database_name` and `database_id` to the target database. Migration records still go to `insb_d1_migrations`.

## Administrator login and credentials

Passwords use a random salt and native PBKDF2-HMAC-SHA-256 (100,000 iterations, 512-bit output); half is used to verify the password and the other half protects a randomly generated data encryption key. The Workers-native PBKDF2 iteration limit is 100,000. API keys are stored with AES-256-GCM bound to the account ID.

Login sessions use a 256-bit random cookie valid for 12 hours, with Secure, HttpOnly and SameSite=Strict. D1 stores only the session hash, and the data key is encrypted again by the session cookie; client JavaScript never reads the key or the cookie. Write requests validate Origin and X-Panel-Request, and terminal connections validate both login and Origin. Login rate limiting is recorded in D1 per IP and in a global 15-minute window.

The login page and static assets can be loaded publicly; machine management endpoints and the WebSocket terminal require login. Signing out deletes the current server-side session and closes terminals in the current page. This version has no email password recovery, so back up D1 and keep the password safe; do not delete the administrator record to reset an old account. When automation is off, the password is still required to unlock the original credentials; once automation is enabled, anyone with full database access can also recover the backend data key.

This project is for private, personal use and trusts anyone with D1 access with full control. Automation keys and encrypted data live in the same database, and AES-GCM does not provide a security boundary that survives a database leak. Protect the database, its backups and any other application sharing it to the same standard. The web side still keeps administrator login, CSRF protection and webhook authentication, and never returns keys or tokens through the API.

When upgrading from the old Access-based login and the database already contains encrypted accounts, temporarily keep the original `KEY_ENCRYPTION_SECRET` before the first setup. The program verifies that it can decrypt the old credentials and then protects that key with the new administrator password; you can remove the variable after setup succeeds. New installations do not need it.

## Keepalive and the free plan

For one to five machines, the default is a **check every minute**. Cloudflare Cron supports minute-level triggers, so five minutes is not the shortest interval. The program creates a single Cron that handles both keepalive and enabled offline alerts.

| Check interval | Cron invocations/day | Share of the Workers free request quota | Baseline keepalive D1 writes/day for 5 machines running steadily |
| --- | --- | --- | --- |
| 1 minute (default) | 1,440 | 1.44% | about 17,280 |
| 2 minutes | 720 | 0.72% | about 8,640 |
| 5 minutes | 288 | 0.288% | about 3,456 |

As of 2026-10-22, the Workers free quota is 100,000 requests per day; D1 allows 5,000,000 row reads and 100,000 row writes per day. The baseline assumes two scheduler lock writes per tick and two writes per machine per check (the policy result plus the runtime lease and rotation state). At the default one-minute interval this is about 17.3% of the D1 free write quota, below the 20–25% design target. The 2- and 5-minute rows are shown for comparison only.

This is not a guarantee for the whole Cloudflare account: resume tasks, index updates, Telegram messages, page polling, other applications and error retries all add usage. Subrequests from Workers to InstaBox are not billed as additional inbound Worker requests, but the per-execution subrequest limit still applies. The Free plan also limits each Cron invocation to 10 ms of CPU time; waiting on the network does not count as CPU time. After going live, watch the actual Workers and D1 statistics rather than estimating from Cron counts alone. A single background run makes at most 40 requests; notifications may use up to 15 of them in the first 60 seconds, reserving at least 25 requests for keepalive on up to five machines, including a possible rotation. With many accounts, the notification check order rotates, and checks cut off by the budget continue on later minutes.

### Configure background automation

1. Bind the D1 database as `DB` in the Cloudflare dashboard and deploy the new version. No extra Secret and no manual migration are needed.
2. Under **Settings → Trigger Events / Cron Triggers**, confirm that `* * * * *` exists. The deployment configuration already includes this trigger, so do not add a second one. Cron configuration may take a few minutes to propagate. A free account can have at most five Crons in total across all Workers; error `10072` means the limit is full, and changing the frequency will not help. Remove an unused Cron or move to a shared scheduler.
3. Sign in to the panel, click the heartbeat icon next to the terminal button on a machine row, choose a keepalive mode and save. Open **Global renewal settings** in the same dialog to set the lease length, lease name, rotation and auto-resume behavior.

The first time keepalive is enabled or a bot is bound, the program generates a random 32-byte backend key and stores it in D1. Cron uses that database key to read the current account credentials and does not depend on a browser cookie, the administrator password or `AUTOMATION_SECRET`; it keeps running after you close the page or sign out. API keys and bot tokens remain encrypted, and the backend key is in the same database, so the database owner can decrypt them.

**Upgrading from an older version:** an existing database automatically gains the backend key table. While the old `AUTOMATION_SECRET` is still present, signing in to the panel or the next Cron run migrates the old keepalive key and bot token automatically, and the existing keepalive settings and webhook are preserved; you can delete the old Secret afterwards. If the Secret was already removed, signing in and opening the panel restores the keepalive key with the login session. If the bot reports that its credentials cannot be read, re-enter the original bot token and save; there is no need to restore the Secret. Do not delete the key in `insb_automation_keys`, and include that table in backups.

### Keepalive rules

- **Off**: the default. The panel does not renew a lease for the machine, so the normal idle pause applies.
- **Always on**: renew the activity lease on every check, all day.
- **Time windows**: repeat daily, up to five windows. The timezone defaults to the browser timezone and can be any valid IANA zone. Cross-midnight ranges such as `22:00–06:00` are supported. The start is inclusive and the end is exclusive, overlapping windows are rejected, and the panel never suspends a machine outside a window.
- **The lease is what keeps a machine awake.** Every check renews an official InstaBox activity lease named by `leaseName` (default `keepalive`). The lease length is configurable from 120 to 3600 seconds, default 300; keep it comfortably above the one-minute check. A lease renewed every minute defeats the platform's 30-minute idle pause; the panel does not rely on blind `resume` calls for a running machine.
- **Auto-resume** (on by default) wakes a machine that is suspended or stopped by hand. It tries the platform's wake path and falls back to resume or start as appropriate, then renews the lease. Turn it off if a manual pause must stay paused. While a machine is starting, suspending or resuming, a lease may be refused; the next one-minute check retries.
- **Rotation before the run cap.** The free plan stops a machine after its maximum run time and starts a cooldown. When `rotate` is on, the panel watches the remaining run time and, just before the cap, suspends the machine and resumes it immediately. That starts a fresh run and avoids the platform cooldown. The rotation margin is 10 minutes by default and can be set from 1 to 120 minutes. Rotation runs only while the machine is running, the run timer is known, the remaining time is at or below the margin, and no cooldown is active. At most one rotation happens per scheduled tick, and it is budget-aware.
- **Unlimited machines are never rotated.** `maxRunMinutes <= 0` means the platform does not cap the run; the panel does not rotate such a machine.
- **Cooldowns are respected.** A machine in a platform cooldown is skipped and the reason is reported. A lease cannot wake a machine during a cooldown.
- **Rotation has a cost.** The suspend/resume pair takes a few seconds, during which services are unavailable, and it may drop SSH sessions. Schedule work accordingly. If the resume fails, the machine is left suspended and the next one-minute check wakes it when auto-resume is on.
- Keepalive is limited to **five machines at once**, to protect the free plan.
- Turning keepalive on means a manual pause may be undone by the next check. To pause for a long time, turn keepalive off first. Disabling or removing an account stops keepalive for its machines; turning a policy off releases its lease immediately, while removing the account lets any remaining lease expire within the configured lease length (up to one hour).
- Wake and rotation results are recorded on the machine's keepalive record (last result and kind) and shown in the keepalive dialog; they do not create machine action records. Concurrent Cron runs are serialized by the scheduler lock, so one tick cannot rotate the same machine twice.
- Cloudflare's free quota and InstaBox's machine running costs are separate. Keepalive and rotation increase actual running time and are subject to InstaBox's quota and permissions.

Global settings are stored in D1: `leaseTtlSeconds`, `leaseName`, `rotate`, `rotateMarginMinutes` and `autoResume`. In the UI they live under **Keepalive → Global renewal settings**. The API exposes `GET` / `PUT /api/keepalive` for the overview and global settings, `PUT /api/accounts/:id/machines/:machineId/keepalive` for one machine's policy (`mode` of `off`, `always` or `windows`, plus `timezone` and `windows`), and `POST /api/accounts/:id/machines/:machineId/keepalive/release` to drop a lease immediately. The lease and rotation runtime state is kept in `insb_keepalive_runtime`; the global settings are kept in `insb_keepalive_settings`. Changing the lease name does not remove leases stored under the old name; they expire on their own.

Sources: [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/).

## Telegram bot

### Binding

1. Bind `DB` and confirm that the Worker is deployed over HTTPS; no extra backend Secret is needed.
2. Create a dedicated bot with Telegram's official **@BotFather** and copy the bot token. Send `/start` to your own bot first so it is allowed to message you.
3. Get your own Telegram **numeric user ID**. Do not enter `@username` or a group ID. The private chat ID is the same as your user ID.
4. Sign in to the panel, click **Telegram** in the top-right corner, and enter the token and private chat ID. Offline alerts are unchecked by default.
5. Click "Connect bot". The panel validates the bot and the private chat and registers `/api/telegram/webhook` automatically. The token is not shown again after saving.

Only commands sent by the bound user in that private chat are accepted; other users and group messages are ignored. The webhook also validates Telegram's random secret header, so calling the URL directly cannot control machines. Never put the bot token in a public repository.

The transport is a **webhook**, not polling: saving the binding calls `setWebhook` with the panel's `/api/telegram/webhook` URL, `max_connections` 1, `allowed_updates` limited to `message` and `callback_query`, and a random secret token. The panel also installs a per-chat command menu so the commands appear in Telegram's menu for that chat.

If Cloudflare Access is enabled, add an entry rule that allows Telegram callbacks to `/api/telegram/webhook` only; otherwise Telegram cannot get through Access. That path is still protected by the application's webhook secret and chat identity checks.

### Commands

Sending `/start` or `/accounts` is the recommended way to begin. Use the buttons below the message to choose an account, then a machine, then an action. Lists support previous page, next page and refresh. The status page offers resume or suspend depending on the current state, and suspend requires a second "Confirm suspend" tap. Button navigation updates the original message when possible and sends a new message when the old one cannot be edited. Offline alerts include a "View status" button. Machine and account names are escaped safely, and messages use bold headings, state icons and a machine ID that can be copied.

**Upgrading from an older version:** save the Telegram settings once in the panel (the token may be left blank) so the bot subscribes to button callbacks, then send `/accounts` to get the new list. Buttons expire after seven days, and re-saving the binding invalidates older buttons; you can always request the list again. New tables are created automatically, with no manual migration. Buttons also validate the webhook secret, the private chat and the bound user. Short identifiers keep long IDs under Telegram's 64-byte limit, and pressing the same action button twice reuses the original request.

| Command | Function |
| --- | --- |
| `/start` | Open the bot, show the help text and the button menu |
| `/accounts [page]` | List all connected accounts, including disabled ones; paginated |
| `/machines <accountID> [page]` | List machines and states for the given account |
| `/status <accountID> <machineID>` | Show machine state, service readiness, run time and lease |
| `/resume <accountID> <machineID>` | Resume a suspended machine |
| `/suspend <accountID> <machineID>` | Suspend a running machine; asks for confirmation |
| `/wake <accountID> <machineID>` | Wake a paused machine and renew its lease |
| `/keepalive <accountID> <machineID>` | Show keepalive and lease state, with on/off controls |
| `/release <accountID> <machineID>` | Drop the activity lease |
| `/activity` | Show the most recent operations and their source |
| `/notifications on` | Turn offline alerts on |
| `/notifications off` | Turn offline alerts off |
| `/help` | Show the command reference |

Machine IDs use Telegram `copy_text` buttons, so you can copy an ID without typing it. Suspend always asks for confirmation before the request is submitted. The command menu installed on save lists `/start`, `/accounts`, `/machines`, `/status`, `/resume`, `/suspend`, `/wake`, `/keepalive`, `/release`, `/activity`, `/notifications` and `/help`.

Manual commands remain available: use an account alias that matches exactly one account, or the full account ID from the panel, plus the full machine ID. When resume or suspend reports "accepted", the task is still running; use the status button or `/status`, and the result is also stored in the panel's operation log. A repeated webhook does not run an already processed command again.

### Offline alerts

Alerts share the every-minute Cron with keepalive; no separate timer is needed. When enabled, the check reads the machines of every enabled account. The first check establishes a baseline; afterwards it alerts when a machine goes from running to suspended, stopped, error or missing from the full list. A network error or a failed API query is never treated directly as an offline machine.

Each continuous offline period is reported once; a later offline event after the machine has run again produces a new alert. A failed send keeps the pending message and retries it, and if keepalive brings the machine back first, the alert is still delivered with a note that it is running again. A shared machine is not considered deleted just because one account cannot see it; the panel alerts only after every enabled account's full list has been read successfully and none contains it. Periodic checks cannot catch a brief outage that starts and ends between two checks. If Telegram receives a message but the reply is lost in transit, a duplicate delivery is still possible in rare cases. Turning alerts off does not affect queries or machine control; disconnecting the bot stops Telegram control and alerts, while keepalive settings remain.

Until a real bot token is supplied, local tests use a simulated Telegram API. That does not replace a real send/receive check after deployment.

## Web terminal

No extra VPS, SSH private key or long-lived SSH token is required:

~~~text
Browser xterm.js
  → same-origin WebSocket /api/accounts/:id/machines/:machineId/terminal
  → Worker validates the administrator login and Origin, decrypts the account API key
  → InstaBox /v1/machines/:id/terminal?session=panel&wake=0
  → real PTY login shell
~~~

It uses the official WebSocket terminal protocol and provides an SSH-terminal-like interactive experience; it is not a general TCP SSH client or an SFTP tool.

- Binary frames carry terminal bytes; text frames carry resize/session/exit/taken/error control messages.
- It uses a separate persistent `panel` session. A session has one viewer; after another page takes it over, the panel does not grab it back automatically.
- When minimized, the window collapses to the bottom-right corner and the connection and output continue. Clicking the entry or the terminal button on the machine row restores the previous position, size and font size. Minimizing has no automatic disconnect countdown.
- Clicking the window's × collapses it and starts a 60-second countdown; reopening it cancels the countdown. When the countdown expires the window is removed and the connection closes. The × next to the bottom-right entry disconnects and removes the window immediately. The timer runs in the current front-end page; after the browser sleeps or throttles, it checks the real deadline when the page resumes.
- Refreshing the page, closing the page or signing out disconnects the current page's connections; route changes do not. Disconnecting is not the same as ending the remote persistent shell: the reconnect button restores the session and recent output, but unsent input is not replayed.
- `wake=0` prevents the connection from waking the machine implicitly. When a machine is suspended or stopped, resume or start it with the buttons first.
- Terminal input and output count as activity and may extend machine runtime; the GET requests that list machines do not.
- ANSI colors, Vim, top, tmux and similar tools are supported by the real PTY. Syntax highlighting while typing depends on the remote shell, for example Fish or zsh-syntax-highlighting; the panel does not modify the machine's configuration.
- Ctrl+C / Ctrl+D / Ctrl+L / Ctrl+R, Tab, the arrow keys and Esc are passed to the terminal. Esc does not close the terminal window.
- The terminal is a non-modal floating window and does not dim or disable the page behind it. Drag the title bar to move it, resize from any corner while the opposite corner stays fixed, within the minimum size and viewport bounds; click a window to bring it to the front. Up to eight terminals for different machines can be kept open at once, including collapsed windows. Opening the same machine again restores and focuses the existing window.
- The title bar has copy, paste, font-size, maximize/restore and close buttons. The connection state sits at the lower left: bright green when connected, orange-red when disconnected, with a reconnect button.
- Maximize fills the current web page; double-clicking the title bar also toggles it. The old fullscreen error came from requesting browser fullscreen on a native `dialog`; the panel now maximizes inside the page and needs no browser fullscreen permission. Browser F11 can still hide the browser interface.
- Ctrl+Shift+C / Ctrl+Shift+V copy and paste, and the title bar has buttons too. Ctrl+W, Ctrl+L and similar shortcuts may be reserved by the browser or operating system; use the shortcut buttons at the bottom instead.
- Copy and paste require HTTPS and browser permission. Remote OSC 52 clipboard commands are disabled.
- The login session is checked when the WebSocket is established. Signing out closes that page's terminals and prevents the session from connecting again; terminals already open on other pages are not revoked by the server immediately. Close those windows, or suspend the machine or revoke the API key in InstaBox if needed.
- InstaBox currently allows at most eight open terminals per user. Platform updates, network problems and machine lifecycle operations can all disconnect a terminal.

## State and failure handling

Running, suspended and stopped are different states. Suspending usually preserves memory and processes; resuming may still fall back to a cold start, and the operation log notes when `runtime.processesPreserved=false`. `runtime.ready` separately indicates whether the service is ready.

Every operation is written to D1 first and then sent upstream with an Idempotency-Key. A 202 only means the request was accepted; success is shown after the completion task is queried. Retrying the same request reuses the original key; if the network drops after submission, the panel shows "result unconfirmed" and lets you "retry the original request" from the operation log. After six days the panel stops retrying with the original request, so it cannot run twice after the upstream seven-day idempotency window expires.

Web and Telegram actions share the same operation log and show "Source: From web / From Telegram". The source is determined and persisted by the server; retrying the original request does not overwrite it. Keepalive is lease-based: a routine check, a skip outside a window, a wake or a rotation updates the keepalive record and overview instead of creating a machine action row, so the log is not flooded every minute. A Telegram status query never creates a record. Historical records created before sources existed show "Historical record, source not recorded"; the panel does not guess. The new source table is created automatically, with no manual SQL.

Upstream tasks continue after the page is closed. Reopening the panel recovers unfinished tasks from D1. An account with unconfirmed tasks cannot be removed yet, so the query credentials are not lost. Removing an account clears its credentials and keeps the audit records; it does not call the machine delete API.

Account states are independent, and an invalid key in one account does not affect the others. Data older than 30 seconds is marked stale, and a failed query keeps the last successful result. Each account is read for at most 30 pages; an invalid cursor or an exceeded limit reports an explicit error instead of silently returning part of the machine list.

## Verification

~~~sh
npm run check
npm test
npm run build
npm run worker:check
npm run test:browser
~~~

- Backend tests use a real local D1 and workerd with a simulated upstream; they never read real credentials.
- Port tests cover listing, publishing, renaming while keeping the address, confirmed cancellation, account and permission isolation, fixed and reserved port validation, 204 responses, lost responses, malformed data and malicious links. The browser check also covers copying, account switching, quota, read failures, suspended machines and the mobile layout.
- Coverage includes automatic table creation, concurrent first-time setup, password login, expired and signed-out sessions, rate limiting, preserving old credentials, encryption, CSRF, pagination, account isolation, key replacement, operation idempotency and offline recovery. The shared-database test pre-creates another application's tables and indexes with the same names and confirms that initialization and operations do not modify their data.
- WebSocket tests proxy a real connection between two local Workers and verify UTF-8/control bytes, resize, Origin protection and that credentials do not leak.
- Automation tests cover keepalive and the bot with only `DB` bound, automatic backend key generation and migration from older versions, keepalive windows, real workerd scheduled events, Cron deduplication, the concurrent enable limit, state decisions, failure cooldown, lost-response retry, concurrent operations across the panel, bot and scheduler, notification budget isolation, Telegram identity restrictions, webhook save failures, command idempotency, shared-machine offline event deduplication and the follow-up alert after recovery. They also cover lease renewal, rotation and cooldown handling.
- Browser tests cover first-time setup, password login, keepalive modes and five time windows, the global lease and rotation settings, Telegram settings, suspend and resume, account management, route refresh and back/forward, footer links, corner resizing and maximizing several terminals, minimize/restore and mobile sign-out. A simulated WebSocket and browser clock verify keeping the connection, the 60-second disconnect, cancelling the countdown, immediate disconnect and sign-out cleanup. Screenshots and reports are stored in test-results/. Telegram tests cover rich-text escaping, button pagination, long IDs, identity checks, expiry and rebinding, suspend confirmation, repeated callbacks and the offline alert button. They also cover the command menu, `copy_text` buttons and the webhook secret.
- Browser tests prefer an installed Edge/Chrome on Windows. Other environments can set PLAYWRIGHT_EXECUTABLE_PATH, or run `npx playwright install chromium` first.
- Desktop and snapshot checks cover takeover and hand-back, minimizing, mobile, snapshot creation and name-confirmed deletion, resubmitting after an explicit failure and retrying the original request after a network failure. The desktop protocol tests use a real local WebSocket service and noVNC and verify RFB framebuffer pixels, keyboard and mouse input, read-only mode and disabled input after the status stream is lost; the Workers proxy has a separate real WebSocket forwarding test.

Without a real account key or bot token, local tests can only validate the implementation and protocol forwarding; they do not prove an end-to-end pass through real Cloudflare and Telegram. After deployment, verify in this order:

1. Use a disposable test machine to check manual suspend, resume and the terminal, and confirm the actual organization permissions and terminal availability.
2. In the Cloudflare dashboard, confirm `DB` and the single `* * * * *` Cron; no Secret is needed. Turn on all-day keepalive for the test machine, suspend it, close the page, wait for a later Cron run, then sign in again and check the machine state plus the keepalive status and latest result. Cron configuration updates may take time to propagate.
3. Verify that keepalive renews the lease inside a window and does not act outside it, then turn the test keepalive off.
4. Bind the private bot and verify `/accounts`, `/machines`, `/status`, `/resume`, `/suspend`, `/wake`, `/keepalive`, `/release` and `/activity`; commands from another user should get no response. With alerts on, wait for one check to establish the baseline, then suspend the test machine and confirm that one alert arrives instead of a repeat every minute. Turning alerts off and disconnecting the bot should stop alerts.
5. Watch the Workers Cron results and CPU time and the daily D1 reads and writes. A free Cron invocation has only 10 ms of CPU, so confirm with real statistics; do not judge quota safety from local tests and daily invocation counts alone.

## Deploying code-server on a machine

A standalone [one-step installer](tools/install-code-server.sh) provides a native install, systemd management and automatic port forwarding on Debian/Ubuntu, and publishes an HTTPS entry in InstaBox. Re-running it preserves the password and other editor settings.

Copy the script to the target Linux host and run `bash install-code-server.sh`; see [deployment, storage use and usage notes](docs/CODE_SERVER.md).

## Port forwarding

Click the **port-forwarding icon** on a machine row, or open the machine details and click **Ports**, to see existing forwards. You can publish a port, rename it, copy or open its public address, and confirm cancellation. Renaming keeps the original address; to change the service port, publish the new port first and then cancel the old forward.

Viewing requires `machines:read`, and changing requires `machines:write`. Each machine can expose at most **16** ports in the range **1024–65535**; `5901`, `6768` and platform-configured control ports are reserved. The service must already be running inside the machine; publishing a port does not start it.

This provides a **public HTTPS address for an HTTP service** on the machine; it is not general TCP/UDP forwarding. Anyone with the address can reach the service, so put login protection in front of sensitive services. The address is unavailable while the machine is suspended or stopped; cancelling a forward invalidates the address and drops existing connections, while the service inside the machine keeps running.

No new D1 binding or database migration is needed. See [Port forwarding](docs/PORT_FORWARDING.md) for detailed operations, endpoints and error handling.

## Remote desktop and snapshots

The monitor icon on a machine row and **Desktop** in the details page open the remote desktop. The first connection is read-only; after clicking "Take control", you can choose 1024×768, 1280×720, 1600×900 or 1920×1080 to the left of "Hand back to AI"; "Fit window" keeps the server's current resolution and scales the picture. An actual change requires the VNC server to support dynamic desktop sizes. After taking control you can also use the mouse and keyboard and copy plain text in both directions: send the local clipboard to the VM, or copy inside the VM and click "Copy to this device". A notice that clipboard content was received from the machine appears to the right of the control status. Copying to the local machine requires a click to confirm, HTTPS and browser clipboard permission; older VNC clipboard formats may not support Unicode. "Hand back to AI", minimizing or closing the window returns control and clears the staged text. Input is disabled when the status stream is lost; after the desktop disconnects, use "Reconnect desktop". If the machine is not running, resume or start it first; if no desktop is installed, you can install one from the window. Terminals and desktops share a maximum of eight windows.

Open **Snapshots** in the sidebar or use the archive icon on a machine row. The machine icon deep-links to the library with the account and machine filters already applied. The page has account, machine, status and sort filters plus search, and keeps one primary action: **New snapshot**. Creation opens a focused dialog for the machine, name, description and whether to include `/data`; a running machine, or a fully stopped machine with no operation in progress, can create one, while a suspended machine must be resumed first. The card then shows **Saving** until the snapshot is usable. Delete is in the card footer and opens a confirmation dialog that requires the full name. In-progress and unconfirmed requests appear above the list with a retry action, and permission details live in a disclosure instead of a wall of text.

Snapshot keys additionally need `images:read`, `images:write` and `images:delete`. A full snapshot includes the files and credentials in `/data`; it does not save memory or running processes. When the result of a request is uncertain, use "Retry original request" with the same idempotency key; after six days, check the result in the official console. New tables are created automatically, with no manual migration.

The panel code and local protocol/browser checks are complete; the real Cloudflare-to-InstaBox desktop and snapshot path still needs post-deployment verification. The computer-use MCP on the target VPS is configured, and screenshots, input, saving and control handover have been tested. Model vision has not passed yet: image requests through the current relay time out, and plain-text requests also timed out, so this is not evidence that the model lacks image support. See [Remote desktop and AI notes](docs/REMOTE_DESKTOP_COMPUTER_USE.md) and [current handoff](docs/SESSION_HANDOFF.md).

## Project layout

~~~text
src/client/       React pages, xterm.js terminals, noVNC desktop, snapshots, local demo
src/worker/       automatic schema setup, login, accounts, lifecycle, desktop proxy, snapshot requests
src/shared/       types shared by client and worker
migrations/       D1 database migrations
tests/            backend and real Workers protocol tests
tools/            browser checks and master-key generation
wrangler.jsonc    Cloudflare deployment configuration
wrangler.d1.jsonc optional manual D1 migration configuration
~~~

Official references: [API keys and SDK](https://instabox.sh/docs/keys-sdk) · [OpenAPI](https://api.instabox.sh/v1/openapi.json) · [Workers WebSockets](https://developers.cloudflare.com/workers/runtime-apis/websockets/).

## Illustrated tutorial
[Illustrated tutorial (Chinese)](https://cfnote.zuichu.de/blog/122/%E5%BC%80%E6%BA%90%E5%9F%BA%E4%BA%8Ecf%E7%9A%84instabox%E5%A4%9A%E8%B4%A6%E5%8F%B7%E5%A4%9A%E6%9C%BA%E5%99%A8%E4%BF%9D%E6%B4%BB%E7%AE%A1%E7%90%86%E9%9D%A2%E6%9D%BF)

## Friends
[LinuxDo](https://linux.do)
