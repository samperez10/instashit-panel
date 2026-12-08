# InstaShit Panel

A private multi-account management panel for InstaBox, built on Cloudflare Workers. Manage machines, terminals, desktops, files, ports, snapshots, monitoring and keepalive from one interface, on desktop or mobile.

## Quick start

You need a Cloudflare account, an InstaBox API key with **`machines:write`**, and Git. Node.js 22.12+ is required on desktop; the Termux path installs Wrangler itself. No VPS, SSH key, encryption secret or manual SQL is needed.

### Linux, macOS, WSL or Git Bash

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

### Termux

```sh
pkg install -y git
git clone https://github.com/samperez10/instashit-panel.git
cd instashit-panel
sh deploy-panel.sh
```

On Termux the script installs [wrangler-termux](https://github.com/samperez10/wrangler-termux), signs in with `wrangler login`, lets you pick or create a D1 database, installs dependencies without Android-incompatible `workerd` scripts, builds with Termux-safe entry points, and deploys with Wrangler.

Direct subcommands are also available (`setup`, `deploy`, `update`, `login`, `status`, `termux`):

```sh
sh deploy-panel.sh setup    # interactive setup (Worker name, D1 picker/create, deploy)
sh deploy-panel.sh update   # git pull, sync deps if needed, build & redeploy
sh deploy-panel.sh status   # check environment, Cloudflare auth, and D1 target
```

### After deploy

1. Open the URL printed by the script.
2. Create the administrator with a password of at least 12 characters. The setup page closes permanently after the first successful setup.
3. Add an InstaBox account. Create the API key under **Profile → API keys** and grant `machines:write`; it includes read access and covers terminals, files and the desktop. Snapshots also need `images:read`, `images:write` and `images:delete`.
4. Optionally connect Telegram, then enable keepalive on a machine.

The full guide — the one-command flow, the dashboard-only path, D1 binding, first login, daily use and troubleshooting — is in **[Deploy InstaShit Panel](docs/DEPLOY.md)**.

## Features

- Multiple InstaBox accounts with aliases, pagination, duplicate-machine merging and per-account enable/disable.
- Confirmed stop, start, suspend and resume with task progress, idempotent requests and a persisted operation log.
- xterm.js terminal with ANSI colors, Unicode, control keys, resize, copy/paste, font size, floating windows and reconnect.
- noVNC remote desktop with view-only mode, takeover and hand-back, resolution selection, clipboard transfer, zoom and reconnect.
- File management: browse, preview, download, create folders, rename, delete, and chunked multi-file upload up to 20 GiB with resume.
- Port forwarding: list, publish, rename, copy and cancel public HTTPS ports.
- Snapshot library with filters, search, create (full or `/data` only) and name-confirmed delete.
- Machine monitor with CPU, memory, disk, network and GPU history, filesystem health and a process list.
- Lease-based keepalive with time windows, auto-resume and rotation before the free-plan run cap.
- Private Telegram bot with inline buttons for accounts, machines, status, metrics, ports, snapshots, keepalive and offline alerts.
- Admin login, CSRF and Origin checks, rate limiting, encrypted API keys and encrypted Telegram tokens.
- Dark, light and system themes; labeled desktop sidebar, machine table and mobile cards with a fixed bottom bar.

## Daily use

| Page | What it does |
| --- | --- |
| **All machines** | Every account's machines, with filters and search. Open **Details** for terminal, desktop, files, ports, snapshots, monitor, keepalive and stop. |
| **Snapshots** | The snapshot library. Create from a card or a machine row; delete by confirming the full name. |
| **Monitor** | Metrics, disk health and processes for one machine. |
| **Activity** | Web and Telegram operations with retry and unconfirmed-result handling. |
| **Telegram** | Bind a private chat and install the button menu. |

The panel polls every 10 seconds while the tab is visible and backs off in the background. Keepalive runs on the Worker's every-minute Cron trigger, so it continues after you close the page.

### Keepalive

The default limit is **5 machines** and is configurable from **1 to 200** in **Global renewal settings**. Above 20 the dialog warns that the setup goes beyond Cloudflare Free-plan guidance and may need a paid Workers/D1 plan. The scheduler checks up to **8 policies per minute**, oldest first, and renews each machine's official activity lease before it expires.

- **Always on** renews the lease on every check.
- **Time windows** supports up to five daily ranges, cross-midnight ranges and any IANA timezone.
- **Auto-resume** wakes a machine that was suspended or stopped by hand.
- **Rotation** suspends and immediately resumes a running machine just before the free-plan run cap, avoiding the cooldown.

The default lease is 300 seconds. If you raise the machine limit, raise the lease length so every machine is checked before its lease expires; the dialog shows the recommended value.

### Telegram

1. Create a bot with **@BotFather** and copy the token.
2. Send `/start` to your bot from your own account.
3. Find your **numeric Telegram user ID** — not `@username` and not the bot ID.
4. In the panel, open **Telegram**, paste the token and the numeric ID, and save.
5. Send `/start` or `/accounts` and use the buttons.

If Cloudflare Access is enabled, allow `/api/telegram/webhook` through it. Re-save the Telegram settings after changing the Worker URL so the webhook is updated.

## Security

- Complete your own setup before sharing the URL; the first successful setup becomes the administrator.
- API keys and bot tokens are encrypted in D1. The backend key is stored in D1 too, so anyone with database access can decrypt them. Protect D1, its backups and any other app sharing the database.
- Passwords use PBKDF2-HMAC-SHA-256. Sessions are HttpOnly, Secure and SameSite=Strict; write requests validate Origin and a panel header.
- Never commit `.env` files, `.dev.vars`, `.wrangler.deploy.json`, API keys or the administrator password.
- There is no password-recovery email. Keep a D1 backup and store the password in a password manager.

## Updating

```sh
sh deploy-panel.sh update
```

This pulls the latest commits, refreshes dependencies if `package-lock.json` changed, rebuilds, and redeploys to the Worker and D1 database saved in `.wrangler.deploy.json`. Or push to GitHub if Workers Builds is connected. Accounts, keepalive settings and snapshots live in D1 and persist. New tables and columns are created automatically on the first request after an update.

## Development

```sh
npm ci
npm run dev        # demo mode at http://127.0.0.1:5173
npm run check
npm test           # Linux/CI: uses workerd
npm run build
```

On Termux, run Vite directly because npm shebang shims need `/usr/bin/env`:

```sh
npm install --ignore-scripts
node node_modules/vite/bin/vite.js --mode demo --host 127.0.0.1
```

Backend and browser tests need `workerd` and Playwright, which have no Android build; run them on Linux or CI. Deploying from Termux works through `wrangler-termux`.

## Documentation

- [Deployment guide](docs/DEPLOY.md)
- [File management](docs/FILE_MANAGEMENT.md)
- [Port forwarding](docs/PORT_FORWARDING.md)
- [Remote desktop and computer use](docs/REMOTE_DESKTOP_COMPUTER_USE.md)

## Project layout

```text
src/client/       React pages, terminal, desktop, monitor, snapshots and demo
src/worker/       schema setup, login, accounts, lifecycle, proxies and Telegram
src/shared/       types shared by client and worker
migrations/       D1 migrations
tests/            backend and Workers protocol tests
tools/            browser checks and deploy config generator
deploy-panel.sh   one-command Linux/macOS/WSL/Termux deploy
deploy-panel.ps1  one-command Windows deploy
docs/DEPLOY.md    setup tutorial and troubleshooting
wrangler.jsonc    Cloudflare deployment configuration
```
