# Deploy InstaShit Panel

This guide takes you from a clean machine to a working panel. The fast path is
one command; the dashboard path needs no local Node.js.

## What you need

| Requirement | Notes |
| --- | --- |
| Cloudflare account | The free Workers and D1 plans work for a small panel. A paid plan is only suggested above 20 keepalive machines. |
| InstaBox account | Create an API key under **Profile → API keys**. Grant **`machines:write`** (it includes read access and is enough for terminals, files and the desktop). Snapshots also need `images:read`, `images:write` and `images:delete`. |
| Node.js 22.12+ | Desktop only; the Termux path installs Node.js and Wrangler with `wrangler-termux`. |
| Git | To clone and update. Windows users can use Git for Windows, WSL or GitHub Desktop. |
| A browser | Cloudflare login and the panel itself. |

You do **not** need a VPS, an SSH key, a Cloudflare Access policy, an encryption
secret or a manually generated password hash. The Worker creates its own tables
and keys on first use.

> **Termux / Android:** supported through
> [wrangler-termux](https://github.com/samperez10/wrangler-termux). The deploy
> script installs it when missing and uses `wrangler login` (automatic
> device-code OAuth on Termux), so no localhost OAuth callback is needed.

## Path A — one command (recommended)

### macOS, Linux, WSL or Git Bash

```sh
git clone https://github.com/samperez10/instashit-panel.git
cd instashit-panel
sh deploy-panel.sh
```

### Windows PowerShell

```powershell
git clone https://github.com/samperez10/instashit-panel.git
cd instashit-panel
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\deploy-panel.ps1
```

If you prefer not to change the policy for the window, run:

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy-panel.ps1
```

### Termux

```sh
pkg install -y git
git clone https://github.com/samperez10/instashit-panel.git
cd instashit-panel
sh deploy-panel.sh
```

The first run installs `wrangler-termux`, which provides a pre-packaged,
SHA-256-verified `wrangler` bundle with a runtime `workerd` shim and native
device-code `wrangler login`. Open the printed URL, enter the code, and approve
from any device. No localhost callback or desktop browser is needed.

To install Wrangler manually first:

```sh
pkg install -y curl
curl -fsSL https://github.com/samperez10/wrangler-termux/releases/latest/download/install.sh | sh
wrangler login
wrangler --version
```

The deploy script installs npm dependencies with `--ignore-scripts` so the
Android-incompatible `workerd` postinstall is skipped. It then builds with
`node node_modules/typescript/bin/tsc` and `node node_modules/vite/bin/vite.js`
because Termux has no `/usr/bin/env` for npm's shebang shims. Deploying works;
`wrangler dev` and the backend test suite do not.

Running `sh deploy-panel.sh` in an interactive terminal opens a menu, or you
can call subcommands directly:

```sh
sh deploy-panel.sh setup    # guided setup: login, account, Worker name, D1 picker/create, deploy
sh deploy-panel.sh deploy   # build & deploy reusing saved .wrangler.deploy.json
sh deploy-panel.sh update   # git pull, sync deps if lockfile changed, build & deploy
sh deploy-panel.sh login    # Cloudflare OAuth login
sh deploy-panel.sh status   # inspect Git, Node, Wrangler, auth, Worker, and D1 status
sh deploy-panel.sh termux   # install, repair, or update wrangler-termux
```

During `setup`, the script lists your existing Cloudflare D1 databases so you
can pick one or create a new database (validating the name before calling
Cloudflare). It remembers your chosen Worker name, D1 database, and Cloudflare
account ID in the ignored `.wrangler.deploy.json` file for future deploys and
updates. Override any value with `--name`, `--db`, `--db-id`, `--account-id`,
or the `PANEL_*` environment variables.

### Non-interactive

```sh
PANEL_NAME=instashit-panel \
PANEL_D1_NAME=instashit-db \
CLOUDFLARE_API_TOKEN=... \
sh deploy-panel.sh deploy --yes
```

PowerShell:

```powershell
$env:PANEL_NAME = 'instashit-panel'
$env:PANEL_D1_NAME = 'instashit-db'
$env:CLOUDFLARE_API_TOKEN = '...'
.\deploy-panel.ps1
```

The token needs **Workers Scripts: Edit** and **D1: Edit** for the account. If
the account has several accounts, also set `CLOUDFLARE_ACCOUNT_ID` (or pass
`--account-id`).

On Termux, ambient `CLOUDFLARE_API_TOKEN` is ignored by default so tokens
exported for other tools do not override your OAuth login. To deploy with an
API token on Termux, pass `--use-api-token` (or set `WRANGLER_CLOUDFLARE_API_TOKEN`
or `WRANGLER_TERMUX_USE_API_TOKEN=1`).

### Reuse an existing database or Worker

```sh
sh deploy-panel.sh deploy \
  --name instabox-panel \
  --db instashit-db \
  --db-id 00000000-0000-0000-0000-000000000000
```

If you change the Worker name, the URL changes. Open **Telegram** in the panel
and save the settings again so the webhook points at the new URL. Keepalive,
accounts and snapshots live in D1 and are not affected.

Useful switches: `--dry-run`, `--skip-install`, `--skip-build`, `--no-pull`,
`--yes` (or env vars `PANEL_DRY_RUN=1`, `PANEL_SKIP_INSTALL=1`,
`PANEL_SKIP_BUILD=1`). PowerShell equivalents are `-SkipInstall`, `-SkipBuild` and
`-DryRun`.

### What the script writes

- `.wrangler.deploy.json` — generated from `wrangler.jsonc` with your Worker name and D1 ID. It is listed in `.gitignore`; do not commit it.
- `dist/` — the production build. Also ignored.

It never writes API keys, the administrator password or the Cloudflare token to
disk.

## Path B — Cloudflare dashboard (no local Node.js)

1. Push this repository to your own GitHub account. Keep the source files; do not upload only the README.
2. In Cloudflare, open **Workers & Pages → Create → Workers → Connect to Git**.
3. Select the repository and branch.
4. Set **Root directory** to the directory containing `package.json` (the repository root if the files are at the top level).
5. Build command: `npm run build`. Deploy command: `npx wrangler deploy`.
6. Open **Storage & databases → D1**, create a database (for example `instashit-db`), and copy its **Database ID**.
7. Edit `wrangler.jsonc` and replace `database_name` and `database_id` with your database. The `binding` must stay `DB`.
8. Commit and push the change, then run the deployment.
9. Open **Workers & Pages → your Worker → Settings → Triggers** and confirm the Cron trigger `* * * * *` exists.
10. Open the Worker's `workers.dev` URL, or bind a custom HTTPS domain.

If the Worker reports that no database is bound, open **Settings → Bindings →
Add binding → D1 database**, choose your database and set the variable name to
`DB`. Then redeploy.

> `DB` is the **binding name**, not the database's own name. A database called
> `instashit-db` can be bound as `DB`. Do not enter `DB` as the database name
> when creating it; very short names may be rejected.

## Path C — manual CLI

```sh
npm ci
npx wrangler login
# Edit wrangler.jsonc: set name, database_name and database_id.
npm run deploy
```

`npm run deploy` runs `npm run build` and then `npx wrangler deploy`. Use this
only after you have edited `wrangler.jsonc` for your own account.

## First login

1. Open the URL printed by the script.
2. The first visit shows **Set administrator account**. Choose a name and a password of **at least 12 characters**; confirm it.
3. The setup page closes permanently after the first successful setup. There is no default password and no password reset email. Save the password in a password manager.
4. Click **Add account**, paste the InstaBox API key, optionally add an alias, and save.
5. Open a machine's **Details** to test suspend/resume, then open the terminal or desktop.

Complete your own setup before sharing the URL. The first person to submit the
setup form becomes the administrator.

## Daily use

- **All machines** shows every account's machines; use the sidebar account links to filter.
- **Details** opens terminal, desktop, files, ports, snapshots, monitor, keepalive and stop.
- **Monitor** shows CPU, memory, disk, network and processes for one machine.
- **Snapshots** is the library page; create a snapshot from a card or a machine row.
- **Activity** records web and Telegram operations.
- **Telegram** binds a private chat and installs the button menu.
- **Keepalive** is a tag under each machine state. Open **Global renewal settings** to change the lease, rotation, auto-resume and the machine limit.

The panel polls every 10 seconds while the tab is visible and backs off in the
background. Keepalive runs on the Worker's every-minute Cron trigger, so it
continues after you close the page.

### Keepalive limits

The default is **5 machines**. You can raise it from 1 to 200 in **Global
renewal settings**. Above 20 machines the dialog warns that the configuration
goes beyond Cloudflare Free plan guidance and may need a paid Workers/D1 plan.
The scheduler checks up to **8 policies per minute**, oldest first.

If you raise the limit, also raise the lease length so every machine is renewed
before its lease expires. The dialog shows the recommended value.

## Telegram (optional)

1. Create a bot with **@BotFather** and copy the token.
2. Send `/start` to your bot from your own account.
3. Find your **numeric Telegram user ID** (not `@username`, not the bot ID).
4. In the panel, open **Telegram**, paste the token and the numeric ID, and save.
5. Send `/start` or `/accounts` to the bot and use the buttons.

If Cloudflare Access is enabled, allow `/api/telegram/webhook` through Access;
otherwise Telegram cannot reach the Worker. Saving the binding registers the
webhook automatically.

## Updating

```sh
sh deploy-panel.sh update
```

This pulls the latest commits (`git pull --ff-only`), re-syncs dependencies when
`package-lock.json` changes, rebuilds, and redeploys to the Worker and D1
database remembered in `.wrangler.deploy.json`. Pass `--no-pull` if you want to
deploy local changes without pulling.

Or simply push to GitHub if Workers Builds is connected. D1 data, accounts and
settings persist. New columns and tables are created automatically on the first
request after an update.

Re-running `sh deploy-panel.sh deploy` or `sh deploy-panel.sh update` is safe:
it reuses your saved Worker, D1 database, and Cloudflare account ID from
`.wrangler.deploy.json` and updates the code in place without editing `wrangler.jsonc`.

If your existing Worker is still named `instabox-panel` from an older version,
run it with `PANEL_NAME=instabox-panel` so you update that Worker instead of
creating a second one. The default `instashit-panel` creates a new Worker with a
new URL. After switching, re-save the Telegram settings and delete the old
Worker.

### Plain Wrangler instead of the script

`wrangler deploy` and `npm run deploy` read `wrangler.jsonc`. The checked-in
name is `instashit-panel`, so a plain deploy creates or updates that Worker. To
update an existing `instabox-panel` Worker without editing the file, run:

```sh
npm run build
wrangler deploy --name instabox-panel
```

`--name` overrides only the Worker name. The D1 binding, data, cron and assets
are unchanged. A fresh account should still use `deploy-panel.sh`, or replace
`database_id` in `wrangler.jsonc` with its own D1 ID first.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `Node.js 22.12+ is required` | Install the current LTS from nodejs.org. On Termux, rerun the `wrangler-termux` installer. |
| Termux cannot start `wrangler` or `workerd` | Run `sh deploy-panel.sh termux` (or install [wrangler-termux](https://github.com/samperez10/wrangler-termux)), then run `wrangler login`. The deploy script installs it automatically and skips the `workerd` postinstall with `npm ci --ignore-scripts`. |
| `wrangler whoami` fails | Desktop: run `npx wrangler login`, or set `CLOUDFLARE_API_TOKEN`. Termux: run `wrangler login`, or pass `--use-api-token` / set `WRANGLER_CLOUDFLARE_API_TOKEN`. |
| Token rejected | The token needs Workers Scripts: Edit and D1: Edit. Check the account selector with `CLOUDFLARE_ACCOUNT_ID`. |
| `No database named ...` | Create it in **Storage & databases → D1**, then rerun with `PANEL_D1_ID=<uuid>`, or run the script interactively to create it. |
| `ENOENT: Could not read package.json` in Workers Builds | Set the build root to the directory containing `package.json`. |
| Worker says no database is bound | Add a D1 binding named `DB` in the Worker settings, then redeploy. |
| `d1_databases` shows a minus sign during deploy | The config being deployed lost the D1 block. Use `deploy-panel.sh`, or restore `d1_databases` in `wrangler.jsonc`. |
| Telegram does not reply | Check the webhook URL, the numeric user ID, that the sender is the bound user, and that Access allows `/api/telegram/webhook`. Re-save Telegram settings after changing the Worker URL. |
| Cron does not run | Confirm `* * * * *` under Triggers. A free account allows five Crons in total; error `10072` means the limit is full. |
| Keepalive says the limit is reached | Raise the limit in **Global renewal settings**, or turn keepalive off on another machine. |
| PowerShell refuses to run the script | `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass`, then rerun. |
| PowerShell closes immediately | Run it from an existing PowerShell window; the script pauses at the end unless `-NoPause` is used. |
| Lost administrator password | There is no recovery email. Restore a D1 backup, or keep the existing session cookie until you can reset it; do not delete the administrator row casually. |

## Security notes

- Never commit `.env` files, `.dev.vars`, `.wrangler.deploy.json`, API keys or the administrator password.
- API keys and the Telegram token are encrypted in D1. The backend key is stored in D1 too, so anyone with database access can decrypt them. Protect D1, its backups and any other app sharing the database.
- The first setup wins. Do not leave a fresh deployment open to the public before you create the administrator.
- Passwords use PBKDF2-HMAC-SHA-256; sessions are HttpOnly, Secure and SameSite=Strict. Write requests validate Origin and a panel header.
- Cloudflare Access is optional. If you enable it, still allow the Telegram webhook path, and expect the built-in login to remain the application gate.
