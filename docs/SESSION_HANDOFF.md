# Current session handoff

Date: 2026-11-21. This pass adds the machine monitor, a configurable keepalive limit, a consolidated stylesheet, one-command deploy scripts and the deployment tutorial. The last recorded feature work below is from 2026-11-03.

Repository state: `main` is pushed to `https://github.com/samperez10/instashit-panel` (private repository). The Worker is now named `instashit-panel` in `wrangler.jsonc`; the D1 binding still points at `instashit-db` / `3d78984b-e0f5-4aed-aee5-b360dca1d9d0`. Termux is supported through `wrangler-termux`: the deploy script installs it when missing, uses `wrangler-login` device-code auth, installs dependencies with `--ignore-scripts`, and builds with the direct Node entry points. A dry run through config generation and the production build passed on Termux; the actual deploy was not run. `npm run check` and the direct Vite build passed locally; backend and browser suites still need a Linux/CI run.

## Current state: monitor and one-command deploy

Monitor: `/monitor?account=…&machine=…` is a routed page (sidebar, mobile bar, machine details). It shows CPU, memory, disk, network and GPU history for 15m/1h/6h/24h, filesystem health and a process list, with account and machine filters. `MonitorPane.tsx` is the page, `monitor.ts` proxies InstaBox metrics and processes, and `demo-monitor.ts` supplies local demo data.

Keepalive: the limit is now a stored setting. `max_machines` defaults to 5, accepts 1–200, and warns above the 20-machine free-plan guidance. The dialog exposes it under **Global renewal settings**; the worker adds the column at runtime for existing databases and validates it in `validateSettings`. The scheduler still checks up to 8 policies per minute, oldest first.

Deploy: `deploy-panel.sh` (Linux/macOS/WSL/Git Bash) and `deploy-panel.ps1` (Windows) check Node.js 22.12+, install dependencies, log in to Cloudflare, find or create a D1 database, generate `.wrangler.deploy.json` from `wrangler.jsonc`, build and deploy. `tools/deploy-config.mjs` does the config generation. `docs/DEPLOY.md` is the setup tutorial; the README links to it.

Styles: `src/client/theme.css` now holds only tokens, fonts and the reset. `src/client/styles.css` holds layout, components and responsive rules. `src/client/files.css` and `src/client/monitor.css` are lazy-loaded. `src/client/instabox.css` is a one-line pointer to the consolidated layers.

Interface theme: dark is the default; light and system follow. The choice is stored in `localStorage` as `instabox-theme`, applied by an inline script in `index.html` before first paint, and managed by `src/client/theme.ts`. The monochrome system uses Inter and Geist Mono, `#111111`/`#161616` surfaces, white primary buttons, compact radii, a 200px labeled desktop sidebar, and a fixed mobile bottom bar with the four routed views. A topbar control cycles dark → light → system on both desktop and mobile.

Keepalive now uses official activity leases instead of resume calls, and the Telegram bot runs on a webhook (there is no polling loop). The implementation looks like this:

- `migrations/0009_keepalive_leases.sql` adds `insb_keepalive_settings` (a single row with `lease_ttl`, `lease_name`, `rotate`, `rotate_margin_minutes`, `auto_resume` and `max_machines`) and `insb_keepalive_runtime` (per-machine `lease_expires_at`, `last_kind`, `run_left_minutes` and `cooldown_until`).
- `src/shared/keepalive.ts` holds the defaults (`leaseTtlSeconds` 300, `leaseName` `keepalive`, `rotate` true, `rotateMarginMinutes` 10, `autoResume` true) and validates the lease length (120–3600 seconds) and rotation margin (1–120 minutes). The margin is measured against the run cap, not the lease length.
- `src/worker/keepalive.ts` checks up to eight oldest policies on every one-minute tick, renewing each lease inside its TTL; it wakes manually suspended or stopped machines when `autoResume` is on, and rotates a running machine just before the free-plan run cap by suspending and resuming it. Rotation is limited to one per tick, is budget-aware, is skipped during a platform cooldown, and never runs when `maxRunMinutes <= 0`. The limit defaults to five machines and is configurable from 1 to 200; checks remain eight least-recently-checked policies per tick. The dashboard shows one keepalive tag per machine instead of a separate overview strip.
- `src/client/KeepaliveForm.tsx` exposes the per-machine mode, timezone and windows, plus **Global renewal settings** for the lease length, name, rotation, auto-resume and machine limit.
- The API is `GET` / `PUT /api/keepalive`, `PUT /api/accounts/:id/machines/:machineId/keepalive` and `POST /api/accounts/:id/machines/:machineId/keepalive/release`.
- `src/worker/telegram.ts` uses `setWebhook` with `max_connections` 1, `allowed_updates` of `message` and `callback_query`, and a random secret token. Saving the binding also installs a per-chat command menu. The bot understands `/start`, `/accounts`, `/machines`, `/status`, `/metrics`, `/ports`, `/snapshots`, `/resume`, `/suspend`, `/wake`, `/keepalive`, `/release`, `/activity`, `/notifications` and `/help`.
- Buttons use `copy_text` for machine IDs, suspend requires a confirmation tap, and offline alerts are deduplicated per offline event.

The test and browser results recorded in the older sections below are the latest numbers available in this file. Re-run `npm run check`, `npm test`, `npm run build`, `npm run worker:check` and `npm run test:browser` after any further change to keepalive or Telegram.

## Latest request and continuation (2026-11-03)

The original messages of the previous session `01a19f69-ab92-7830-9e50-4439b4fdd8a1` were read. The user asked for remote desktop resolution changes, with the dropdown to the left of **Hand back to AI**, and for "VM clipboard content received." to be shown directly to the right of "You have control". The previous session had implemented a first version and passed the first browser round, but the final wrap-up was interrupted and nothing was committed or pushed.

This round completed the implementation: after manual takeover the user can choose 1024×768, 1280×720, 1600×900 or 1920×1080; the panel requests the actual remote size through noVNC's RFB extension, waits for the framebuffer to confirm it, and reports a failure and restores **Fit window** after 7 seconds without confirmation. Choosing **Fit window**, dragging the window size or maximizing only changes the picture scale. Control can still be handed back during a resolution change; hand-back, minimize, loss of status, reconnect or close cancels the wait and prevents further automatic size requests, though a request already delivered to the server may still take effect.

During wrap-up, a mouse-coordinate bug caused by a second CSS scale in the first version was reproduced and fixed: a center click in 1280×720 was sent as `(421,236)` instead of `(640,360)`. The container size is now set only temporarily during size negotiation, and noVNC handles scaling afterwards; a real browser protocol check verifies center coordinates and the complete picture in a normal window, maximized and at mobile width. Checks were added for server rejection, reselecting an already active size, cancelling pending requests on hand-back and reconnect, and the clipboard notice and dropdown position.

The standalone desktop protocol/failure-recovery check, the TypeScript check and the production build passed. The full browser regression results are in the acceptance record below. This round changed only local source, browser checks and documentation; nothing was committed, pushed, deployed or applied to a real machine's resolution, and the VNC server's dynamic-size capability still needs acceptance on a real machine. The old untracked install and security documents and images were left as they were.

Acceptance this round: all 25 groups in `node tools/browser-check.mjs` passed, and `errors` in `test-results/browser-report.json` was empty; `npm run build` (including the TypeScript check) and `git diff --check` passed. Screenshots are `test-results/desktop-resolution.png` and `desktop-resolution-mobile.png`. No backend interface changed, and backend tests and the Worker dry-run were not rerun this round.

The user then said "check it in", so the six source, browser-check and documentation files above were committed to the local `main` branch; the exact commit is in the Git record. Nothing was pushed or deployed. The old untracked install and security documents and images were not included in the commit.

## Latest request and state (2026-11-01)

The user pointed out that the remote desktop could copy only from the physical machine to the VM through **Send clipboard** and asked whether bidirectional copying was possible. noVNC 1.7.0's native `clipboard` event was found to receive the VM's RFB ServerCutText; the first version only called `clipboardPasteFrom()` and did not subscribe to that event.

Remote clipboard staging and an explicit **Copy to this device** action were added: while control is held, text received from the VM enables the button, and clicking it writes to the browser clipboard. That user interaction avoids silently overwriting the system clipboard; hand-back, disconnect or reconnect clears the staged text. Physical-to-VM copying keeps the existing **Send clipboard**. The legacy RFB clipboard supports only ISO-8859-1; Unicode depends on the VNC server and noVNC's extended clipboard capability. `README.md` and `REMOTE_DESKTOP_COMPUTER_USE.md` were updated.

The local real-browser WebSocket/RFB check was extended to accept both clipboard directions, and all 25 browser regression groups passed; the type check and production build passed. The user then explicitly asked to "push" on 2026-11-01, so only those six desktop clipboard files were committed and pushed to `origin/main`, without deploying. Install and security-audit material stayed untracked and out of the commit.

## Latest requirement and continuation state

File management was committed and pushed in an earlier round as `dd92984ee62d3c6670099266bb47957104ce236e`. The user then asked for support for files larger than 100 MB, how chunks are merged, where the 95 MiB limit comes from, and specifically questioned the Python dependency. The answers: 95 MiB is the panel's threshold for Cloudflare's 100 MB per-request limit, InstaBox's single-upload endpoint allows 5 GiB, and merging can run on the InstaBox machine through the existing `/exec`. No Python was installed; only the Python version already present in local WSL was checked, and the final implementation has no Python dependency at all.

Chunked upload was added: files above 95 MiB are split into 16 MiB chunks and one file can be up to 20 GiB; the browser and server verify each chunk's SHA-256, a fixed bash/coreutils/flock script merges them in the background on the machine and computes the complete hash, then publishes the target atomically. An encrypted ticket bound to the account and machine works alongside the existing login authentication, with no new D1 table. The browser stores resume metadata, selecting the original file again skips verified chunks, and task temporary directories can be cleaned up; cancelling the browser wait during a merge does not guarantee stopping the merge on the machine. A large-file target may not be a symbolic link. Implementation and space requirements were updated in [File management](FILE_MANAGEMENT.md).

The chunk feature passed: 104 `npm test` items and 25 browser-check groups; the browser report had no `errors`. `node --import tsx tools/upload-assembly-check.mjs` actually merged a 128 MiB binary file in local WSL Ubuntu and passed six groups of checks covering chunk order, complete SHA-256, duplicate chunks, same-name protection, corrupt or missing chunks, interrupted merging and cleanup retry. `npm run build` and the `npm run worker:check` dry-run passed.

The chunk improvements were committed and pushed to `origin/main`; the commit and final push result are in the Git record and this session's replies. Nothing was deployed and no real machine was contacted. The pre-existing untracked install, security-audit documents and images were not modified or included.

## First file-management handoff

The original session `01a192a7-3faf-71b1-b092-b15864887f4c` from the previous night was read. The user's latest request was "server file management, especially uploading into a specified directory". The earlier attempt had only completed the official OpenAPI research with no source changes; this round implemented file management and no longer treated the older port work as the latest task.

`FilePane.tsx`, `file-api.ts`, the demo file system, shared file types and Worker file routes were added and connected to the machine row and details. The feature set: absolute-path browsing, text preview, byte-for-byte download, new folder, rename without overwriting the target, delete confirmed by full path, and sequential multi-file upload into a chosen directory with automatic parent creation, per-file overwrite confirmation, progress, cancellation and manual retry after an error. Session, CSRF and account permissions are reused; only the upload route accepts binary streams, one file was limited to 95 MiB at the time, and the other APIs kept their original JSON limit. No database migration was needed.

Documentation is in [File management](FILE_MANAGEMENT.md), which explains that the platform's same-name check and upload are not atomic, that cancelling can leave a result unconfirmed, the difference between read and write permissions, and the absence of chunked resume at that time. The earlier "you do not need to deploy" constraint was kept. No real server files were touched; local verification and the final commit state are in that round's final reply and the Git record.

Acceptance for that round: 97 `npm test` items passed; 24 `node tools/browser-check.mjs` groups passed with an empty `errors` report; the production build and Worker dry-run passed. It covered workerd upload/download of a 2 MiB binary file, streaming limits and interruption, native browser HTTP upload progress, cancel, lost results, overwrite confirmation, account isolation and the mobile layout. Screenshots are `test-results/files-desktop.png`, `files-mobile.png` and `files-errors.png`. An intermittent timeout in the old port test, caused by selecting the current account twice, was also fixed by adjusting only the test trigger condition.

The user explicitly asked to "push" on 2026-11-01, so the file-management source, tests and documentation were committed and pushed to `origin/main`; the exact commit and push result are in the Git record. The "you do not need to deploy" constraint was still honored and nothing was deployed. The old untracked `docs/INSTALL_AND_USAGE.md`, `docs/SECURITY_REVIEW.md` and `docs/images/` were not modified or included.

## Previous port feature handoff (2026-10-27)

The original final messages of session `01a17856-37e9-7d30-9d31-ce8a5d2323a0` were read. Desktop/snapshots had been pushed to `origin/main` in commit `5e4868ae757c8154da1187ee6662b2f9cfb141c7`. The user then asked to "also support viewing and changing each machine's port forwarding"; that implementation had not been done, and it was the latest task for this round.

`src/worker/ports.ts`, `src/shared/ports.ts`, `src/client/PortPane.tsx` and demo data were added and connected to the machine row and details. It supports listing, publishing, renaming while keeping the original address, copying/opening the address and confirmed cancellation, with account switching when several accounts are available. It validates 1024–65535, the reserved ports 5901/6768 and the name; additional platform-reserved ports are still validated upstream. It proxies only the fixed InstaBox API, reuses session and CSRF checks, and adds no database migration.

A network failure does not repeat a write automatically and does not show an unconfirmed request as successful; the list is read again for checking and the form and errors are kept. Before cancelling it reads the current mapping and asks for confirmation again if the old portId changed. That check cannot replace an atomic conditional delete upstream. Usage is in [Port forwarding](PORT_FORWARDING.md).

The user asked for the port feature to be committed and pushed to `origin/main`, then said explicitly "you do not need to deploy, just push"; only a push was done. Nothing was deployed, and no real machine port was published, changed or cancelled. The older untracked `docs/INSTALL_AND_USAGE.md`, `docs/SECURITY_REVIEW.md` and `docs/images/` were not modified or included.

## Port feature verification this round

- `npm test`: 85 items passed (including 10 new port tests).
- `node tools/browser-check.mjs`: 22 groups passed, and `errors` in `test-results/browser-report.json` was empty. Coverage included publish/rename/copy/cancel, account selection, insufficient permission, network interruption, read failure, quota and mobile layout.
- `npm run build` and `npm run worker:check`: passed; the Worker check was a dry-run and nothing was deployed. Wrangler only warned that the existing `unsafe.metadata` configuration is experimental.
- Desktop and mobile screenshots were reviewed manually: `test-results/ports-desktop.png`, `ports-mobile.png` and `ports-errors-and-quota.png`.

## Earlier user requirements and scope

The original session `01a175d1-93ab-72e2-be22-88ae061d0c8d` was read, confirming that on 2026-10-26 the user authorized development of "see and operate the complete VPS desktop in the browser, while letting the AI operate the same desktop", then added viewing, creating and deleting machine snapshots. This project continues to maintain the panel, the code-server installer and host management; the relay extension source is maintained separately in `D:\Projects\gpt\RelayManager`.

The earlier handoff's description that this was "only a feasibility study, with no MCP development or configuration yet" is out of date and has been replaced by this record and the [usage and implementation notes](REMOTE_DESKTOP_COMPUTER_USE.md).

## Desktop and snapshots completed earlier

- `DesktopPane.tsx`, `desktop.ts`: noVNC desktop, floating window, takeover/hand-back, recent operations, status stream with polling fallback, read-only mode when status is lost, reconnect; a maximum of eight windows together with terminals.
- `SnapshotPane.tsx`, `snapshots.ts`: routed snapshot library with filters/search, create dialog, card-footer delete with name confirmation, D1 idempotent requests and state recovery; migration `0008` runs automatically.
- Demo data, shared types, authentication/cross-account/ticket protection/real Workers WebSocket tests and browser checks.
- `instabox_computer` registered remotely with a backup of the original Codex configuration; MCP screenshot, input, save, refusing input during manual control and resuming after hand-back were tested. No reinstall is needed.
- This round fixed the noVNC browser acceptance: it now uses a real local WebSocket, responds correctly to the client's pixel format and verifies actual pixels and mouse/keyboard input.
- This round fixed the inability to edit after an explicit snapshot failure, polling erasing a submission error, and compatibility with the newer browser's name regular expression; browser checks for failure recovery and retrying the same request were added.

## Desktop and snapshot verification earlier

- `npm test`: 75 items passed.
- `node tools/browser-check.mjs`: 20 groups passed, with an empty `errors` report in `test-results/browser-report.json`; coverage included the desktop protocol and snapshot failure recovery.
- `npm run build`: passed.
- `npm run worker:check`: passed (packaging check only, nothing deployed).

The code passed local acceptance, and on 2026-10-27 the user asked for it to be committed and pushed to `origin/main` for real acceptance. The remote README tutorial and friend-link updates were kept. The actual commit and push result are in the Git record. `.local/` is an ignored diagnostic directory containing connection credentials; do not commit it or copy its credentials into documentation.

## What has not passed

Model vision input has not passed acceptance. Synthetic image probes against the current model and another Grok model both timed out at 150 seconds, and the model catalog still declares only `text`. This check found `/health` and `/v1/models` succeeding, but plain-text generation also timed out at 30 seconds, so the problem is not limited to vision input.

`computer-gateway-health.jsonl` stores the gateway checks. After opening code-server with a temporary headless browser and testing again, the page loaded in about 3 seconds, gateway health and the model list were still normal, but text still timed out at 30 seconds and synthetic images at 100 seconds. Results are in `.local/computer-gateway-browser-probe.jsonl`, and the temporary browser was closed. Reopening the editor alone did not solve it; it is not yet clear whether gateway key reading, the upstream request or stream handling is blocking. The separate project's `gateway.cjs` waits for `getKey` before the upstream timeout control; that is a lead for further investigation, not a confirmed root cause. Do not describe a successful tool layer as successful AI image understanding.

The panel changes have not been deployed, and no real user snapshot has been created or deleted. After going live, the real Cloudflare-to-InstaBox desktop and snapshot path still needs acceptance.

## Next entry point

The current feature set is the lease-based keepalive and webhook Telegram bot described at the top. Check the lease renewal, rotation before the run cap, cooldown skips, the `copy_text` buttons and the command menu on a test machine after deployment. The historical port feature has been pushed; the real path still needs post-deployment verification of existing ports, renaming keeping the address, publishing a new port and cancellation. Do not change the existing entry that serves code-server.

The earlier relay timeout for AI vision remains: investigate the model generation path first, restore normal text replies, then verify synthetic image recognition, the correct capability declaration and the complete model-driven MCP task. Relay code changes belong in the separate project; this project keeps only the integration documentation and the generic configuration tool.
