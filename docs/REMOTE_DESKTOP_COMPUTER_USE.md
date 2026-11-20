# Remote desktop, snapshots and AI control

Updated: 2026-11-03. The desktop now has resolution selection and a clipboard notice in the status bar; this document replaces the earlier feasibility plan.

## Delivered and awaiting verification

| Area | Status |
| --- | --- |
| Panel remote desktop | Implemented: noVNC, floating window, mouse and keyboard takeover/hand-back, resolution selection, two-way text clipboard, operation log, maximize, minimize and reconnect |
| Snapshot management | Implemented: a routed snapshot library with account/machine/status filters, search, create/delete dialogs, save progress and persistent retry |
| Local verification | The 25 browser checks from 2026-11-03, the TypeScript check and the production build passed; earlier backend and Worker acceptance is recorded in the session handoff |
| MCP on the target VPS | `instabox_computer` is registered; screenshots, input, saving, refusing AI input during manual control and resuming after hand-back were tested |
| Model viewing and driving the desktop | Not yet accepted; image requests time out, and plain-text requests through the current gateway also time out, while the model catalog still declares `text` |
| Production panel path | These changes are not deployed; the real Cloudflare → InstaBox desktop and snapshot path needs post-deployment verification |

Being able to operate the desktop through MCP tools does not mean the model can already read screenshots and complete tasks on its own. Tool verification used a dedicated temporary test window and did not send a user's desktop screenshot to the model; the vision probe used only program-generated four-digit images.

## Usage

The monitor icon on a machine row and **Desktop** in the details page open the graphical session of the same VPS. The initial connection is read-only; when the desktop is running and the platform allows pausing the AI, you can click **Take control**. After taking control, you can choose 1024×768, 1280×720, 1600×900 or 1920×1080 to the left of **Hand back to AI**; **Fit window** keeps the server's current resolution and scales the picture, and an actual change requires the VNC server to support dynamic desktop sizes. A notice that clipboard content was received from the machine appears to the right of "You have control". After taking control you can copy plain text in both directions: click **Send clipboard** to send the local clipboard to the VM, or copy inside the VM and then click **Copy to this device**. Because of browser clipboard permissions, VM content is written to the local clipboard only when you click **Copy to this device**, never by a background overwrite. The page must use HTTPS and the browser must allow clipboard access. Handing back to the AI, minimizing or closing clears the staged text and returns control.

The clipboard depends on the formats the VNC server supports: noVNC's extended clipboard can carry UTF-8, while the legacy RFB clipboard supports only ISO-8859-1. Characters outside that range cannot be transferred reliably in either direction and may appear as `?` when sent to the VM.

After choosing a resolution, the panel waits for the remote picture to confirm the size; if it is not confirmed within 7 seconds, it reports a failure and restores **Fit window**. Choosing **Fit window**, resizing the window or maximizing only scales the picture and keeps the VM's current resolution. Handing back control, minimizing, losing the status stream, reconnecting or closing cancels a pending wait; a request already delivered to the server may still take effect. After reconnecting, the panel shows the actual picture of the new connection. Demo mode does not connect to VNC, so resolution selection is unavailable there.

The window supports dragging, corner resizing, in-page maximizing and reconnecting. If the status read fails or times out, input is disabled; a VNC disconnect requires a manual reconnect. Installing or starting the desktop runs through the platform API; a suspended or stopped machine must be resumed or started first. Terminals and desktops share a maximum of eight windows; the platform's real limit also includes connections opened by the same account in other pages.

Snapshots are a routed page at `/snapshots?account=…&machine=…`, reachable from the sidebar, the mobile bottom bar, a machine row archive icon and machine details. The machine entry pre-fills the account and machine filters. The page supports account, machine, status and sort filters plus search, shows a summary and total size, and keeps one primary action: **New snapshot**. Creating one opens a focused dialog for the machine, name, description and full/system-only scope; a full snapshot includes `/data` and the credentials in it, but does not save memory or running processes. A running machine, or a fully stopped machine with no operation in progress, can create a snapshot; a suspended machine must be resumed first. Delete sits in the card footer and opens a confirmation dialog that requires the full name.

Creating requires `images:write`, viewing requires `images:read` and deleting requires `images:delete`. Type the full name before deleting. The page polls every 5 seconds only while a snapshot is saving or a request is pending; otherwise it refreshes every 60 seconds and on demand. An unconfirmed request is kept in D1 and the account cannot be removed yet. After a network error, retry the same request; after an explicit failure, you can modify it and submit again. An unconfirmed request older than six days must be checked in the official console so it is not repeated after the platform's idempotency window expires.

## Implementation and authentication

```text
Browser noVNC
  → same-origin /api/accounts/:id/machines/:machineId/desktop/vnc
  → Worker validates login, Origin and the encrypted connection info bound to the session
  → InstaBox VNC WebSocket
  → XFCE / Xvnc :1 on the VPS

Remote Codex → instabox-computer-use mcp → platform control proxy → the same desktop
```

`DesktopPane.tsx` owns the window; `desktop.ts` proxies status, commands, access tickets, VNC and SSE. The platform API key and short-lived tickets are never sent to the browser in plaintext. The client only receives encrypted connection info bound to the account, machine and login session; a new VNC connection has a 60-second admission window, and continuing the status stream refreshes the platform ticket.

The platform pushes status over SSE every 3 seconds and maintains a control heartbeat for open desktop sessions. When the stream is unavailable the front end falls back to status polling; input is disabled after the local state goes stale. Platform control expires about 30 seconds after the last renewal. The platform shares control state per caller, so multiple tabs of the same account may affect each other; the platform's returned state is authoritative.

`SnapshotPane.tsx` is the routed snapshot library page (filters, cards, create/delete dialogs) and `snapshots.ts` handles the API. Create and delete are written to `insb_snapshot_requests` first, and the upstream call uses the idempotency key `panel-snapshot-<requestId>`. Delete also validates the snapshot name and sends `X-Confirm-Delete` to the platform. Migration `0008_snapshot_requests.sql` is included in automatic schema setup and does not touch another application's tables.

## MCP configuration on the target VPS

At the 2026-10-26 check, the target host already had Debian 13, XFCE, Xvnc `:1`, VNC listening on local `5901`, and the platform computer-use program. No extra desktop or public VNC port was needed.

The configured server is:

```toml
[mcp_servers.instabox_computer]
command = "/usr/local/bin/instabox-computer-use"
args = ["mcp"]
startup_timeout_sec = 45
tool_timeout_sec = 120
```

On another Linux host that already has the platform wrapper, you can use the repository script:

```sh
python3 tools/configure-computer-use.py --check
python3 tools/configure-computer-use.py
```

The script preserves the existing configuration, creates a timestamped backup with mode `0600`, refuses to overwrite a different server with the same name, and then runs the remote Codex strict configuration check; on failure it restores the old content. When the code-server extension is not installed, pass `--codex-binary` to point at the CLI. After configuring, reload the code-server window or start a new Codex session so the new tools are read.

AI input should go through this wrapper, which honors the platform control lock; calling another keyboard or mouse program directly may bypass that lock. The vision capability declaration is maintained by the separate `D:\Projects\gpt\RelayManager` project. This panel has not modified the relay source and has not marked an unverified model as image-capable.

## Verification record and next steps

The local desktop protocol check uses a native browser WebSocket to a local `ws` service and completes the RFB handshake, pixel-format negotiation, framebuffer pixel comparison, mouse and keyboard input after takeover, clipboard text in both directions, input being disabled after hand-back or loss of status, and closing the connection. Playwright's `routeWebSocket` cannot replace that connection directly: the prototype of its mock objects is incompatible with noVNC 1.7.0's channel check and reports `Raw channel missing property: send`.

Resolution verification added on 2026-11-03 checked the RFB SetDesktopSize request and the 1280×720 framebuffer, the remote coordinates of a center click in normal, maximized and mobile-width windows, that scaling does not change the resolution again, recovery after a server rejection, cancellation of pending requests on hand-back and reconnect, and the positions of the clipboard notice and selector. The panel sets the noVNC container size only temporarily during negotiation and then leaves scaling to noVNC, avoiding a second CSS scale that would offset mouse coordinates. This verification used a local VNC protocol service; whether real machines support dynamic sizes still needs post-deployment verification.

Snapshot browser verification also covers name validation, deletion after confirming the name in the dialog, allowing edits after an explicit failure, and reusing the request identifier after a network failure. The HTML `pattern` escapes the hyphen to stay compatible with browsers' Unicode sets regular-expression rules.

The remote history results are in the locally ignored `.local/` directory: `computer-mcp-setup.json`, `computer-mcp-smoke.txt`, `computer-vision-low-probe.json` and `computer-vision-alternative-probe.json`. Gateway diagnostics are in `computer-gateway-health.jsonl`: `/health` and `/v1/models` returned 200, but plain-text generation timed out after 30 seconds. The image probe previously timed out at 150 seconds, which is not enough to conclude that the upstream does not support images. Restore a working generation path first, then verify vision input and the full loop of model tool calls.

A retest on 2026-10-27 with a temporary headless browser opened code-server and the page loaded in about 3 seconds; text requests still timed out at 30 seconds and synthetic image requests at 100 seconds. The temporary browser was closed and the results are in `.local/computer-gateway-browser-probe.jsonl`. Reopening the editor alone did not restore generation; gateway key reading, upstream requests and stream handling still need further investigation.

After deployment, use a test machine to check the real picture, takeover/hand-back and reconnect; then create a snapshot, confirm that saving completes and delete the test snapshot just created. Production snapshot listing and writes were not called in this verification.

API reference: [InstaBox OpenAPI](https://api.instabox.sh/v1/openapi.json). Earlier plan references: [Codex MCP](https://developers.openai.com/codex/mcp), [Computer use integration](https://developers.openai.com/api/docs/guides/tools-computer-use-integration). Attempting to re-read the OpenAI documentation this time was blocked by the site's access restrictions, so no new model-compatibility conclusions were drawn from it.
