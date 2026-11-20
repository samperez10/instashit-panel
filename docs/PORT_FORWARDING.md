# Machine port forwarding

Open it from the network icon on a machine row (port forwarding), or from **Ports** in the machine details. The panel reads the configuration from InstaBox live and does not keep a separate forwarding table in D1; no extra configuration or database migration is required.

## Operations

1. Open a machine's port-forwarding window to see ports, names, publication time and public HTTPS addresses. If several accounts can reach the machine, choose the acting account; requests use only the selected account's key.
2. Click **Publish port**, enter the port of an HTTP service already listening in the machine and an optional name, then click **Publish**. If the name is left blank, `Port <number>` is used.
3. Use the rename button in the list to change a name. Renaming calls the platform's publish endpoint for the same port and keeps the original address; to change the service port, publish the new port and then cancel the old forward.
4. Copy the address or open it in a new tab. Publishing does not start the service, and it does not start or resume the machine.
5. When removing a forward, check the port and name in the confirmation, then click **Remove forwarding**. The public address becomes invalid and active connections close; the service inside the machine is not stopped.

This is an HTTPS public entry for an HTTP service, not general TCP/UDP, SSH or arbitrary destination forwarding. Anyone with the link can reach the public address, and the panel's administrator login does not protect the service on that port; sensitive services need their own login mechanism.

The configuration is kept while a machine is suspended or stopped, but the address returns as unavailable until the machine and service are running again. If public ports are not enabled on the platform, the panel shows an unavailable state. The panel offers HTTPS links only; malformed or insecure addresses are not turned into clickable links.

## Permissions and limits

| Operation | API key permission |
| --- | --- |
| View ports | `machines:read` |
| Publish, rename, cancel a forward | `machines:write` (includes read access) |

Each machine can have at most 16 public ports. A port must be an integer from 1024 to 65535, and a name can be at most 100 characters; `5901` (desktop), `6768` (Orca) and the platform-configured Orca port are reserved. The panel pre-validates the two fixed reserved ports, and additional server-side reserved ports are rejected by the platform.

When the limit is reached you can still rename or cancel existing forwards. When an account is disabled, a read fails or a refresh has not finished, the interface blocks changes so it never acts on an unconfirmed configuration.

## Confirming results and handling errors

The list is read again when the window opens, the account changes, **Refresh** is clicked and a change completes; there is no continuous background polling. A read result does not overwrite a form being filled in or erase a modification error.

A network interruption or upstream failure can happen after an operation has already taken effect. The panel keeps a "submission result not confirmed" notice and reads the list again; it does not republish or delete automatically, and it does not show an unconfirmed request as successful. Check the list first. Before cancelling, the panel reads the platform configuration again and asks for a new confirmation when an old entry has been republished with a changed identifier. This check is not an atomic lock on the platform side; if another client changes the state at the same time, trust the refreshed platform state.

If permission is insufficient, follow the prompt and use a key for the selected account that has the required access. Platform rate limits, exhausted quota and service outages show a clear English message; raw upstream errors, credentials and browser cookies are never passed through.

## Endpoints

All panel endpoints require an administrator session; writes also validate the same-origin Origin, `X-Panel-Request` and a JSON request body.

| Panel endpoint | Platform endpoint | Purpose |
| --- | --- | --- |
| `GET /api/accounts/:id/machines/:machineId/ports` | `GET /v1/machines/{id}/ports` | Returns `{enabled, ports}` |
| `POST /api/accounts/:id/machines/:machineId/ports` | `POST /v1/machines/{id}/ports` | Sends `{port, name}` to publish or rename |
| `DELETE /api/accounts/:id/machines/:machineId/ports/:port` | `GET /v1/machines/{id}/ports` then `DELETE /v1/machines/{id}/ports/{port}` | Sends `{confirmPort, portId}` and cancels after re-checking |

These endpoints follow the InstaBox OpenAPI `PublicPort`, `PublicPortList` and `PublishPortRequest` definitions retrieved on 2026-10-27. Platform endpoints only accept machine and port paths under the fixed API host; they do not accept a user-specified proxy target.

Local tests cover permission isolation, validation, renaming, 204 responses, lost connections, cancellation confirmation, malicious links and desktop/mobile operation. The browser check uses demo data and simulated platform responses; the real Cloudflare → InstaBox path still needs post-deployment verification.
