# One-step code-server deployment

The [installer](../tools/install-code-server.sh) works on its own; you do not need to deploy InstaShit Panel or install this project's npm dependencies.

It targets **Debian / Ubuntu with systemd** and includes checksums for the official amd64 and arm64 packages. A fresh install uses the verified **code-server 4.143.1 / Code 1.143.1** by default; when code-server is already installed, the current version is kept by default.

## Usage

Copy `tools/install-code-server.sh` to the target Linux host and run:

```bash
bash install-code-server.sh
```

If the repository is already cloned on the server, run:

```bash
bash tools/install-code-server.sh
```

Running as a normal account requires sudo; root can run it too. The service always runs as an ordinary Linux account: by default the script uses the invoking user or `SUDO_USER`, and when run directly as root it prefers an existing `user` account and otherwise creates `coder`.

When it finishes, the script prints the access address, the runtime account, the project directory, the systemd service name and the path to the login information file. The password is stored in the printed `Login` file with mode `600` and is never written to the install log.

## What gets configured

- Native installation of the official `.deb`, with SHA-256 verification after download; the temporary install directory is removed on exit.
- systemd starts it at boot, restarts it after an unexpected exit, and waits for the disk holding the project to be mounted.
- Password authentication; an existing password or hashed password is preserved, and a new configuration generates a random password.
- Configuration lives in the user's `~/.config/code-server/` by default, editor data in `~/.local/share/code-server/`, and projects in `~/projects/`. The default InstaBox user's home is `/data/home`, so this content sits on the persistent disk.
- Application ports are discovered automatically, notifications and preview links are shown, and forwarding records are restored. `VSCODE_PROXY_URI` points at code-server's built-in `/proxy/<port>/`.
- When `instabox-port` is detected, one HTTPS entry for code-server is published automatically. A plain VPS listens only on `127.0.0.1` by default and can be reached through SSH forwarding or your own HTTPS reverse proxy.

On first opening a project, if a workspace trust prompt appears, trust the project after confirming where the code came from so the full development features are enabled.

## Automatic port forwarding

Start an application in code-server's terminal, for example:

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

The **Ports** panel at the bottom then shows the port automatically; click the link to preview it. You can also visit:

```text
https://your-code-server-entry/proxy/8000/
```

Previews share the editor's public entry and login protection, so you do not have to publish a separate InstaBox port for every application. Automatic discovery does not start the application process for you.

Some front-end frameworks need configured asset paths, a router prefix and a WebSocket for hot reload. For applications that must preserve the full request path, use `/absproxy/<port>/` and configure the matching base path and preview address in the project. See the [official code-server proxy documentation](https://coder.com/docs/code-server/guide#accessing-web-services).

## Optional parameters

Pass them as environment variables, for example:

```bash
CODE_SERVER_PORT=9090 CODE_SERVER_WORKSPACE=/data/home/projects bash install-code-server.sh
```

| Variable | Default behavior |
| --- | --- |
| `CODE_SERVER_USER` | Picks an ordinary account automatically; creates the named account if it does not exist |
| `CODE_SERVER_PORT` | Keeps an existing port, otherwise uses `8080`; range `1024–65535` |
| `CODE_SERVER_BIND` | Keeps the existing listen address; new configurations use `0.0.0.0` on InstaBox and `127.0.0.1` elsewhere; both addresses are supported |
| `CODE_SERVER_WORKSPACE` | Keeps the project directory recorded by the previous run, otherwise uses `~/projects` |
| `CODE_SERVER_PUBLISH` | `auto`: publish when `instabox-port` exists; `yes`: require the tool; `no`: skip platform publishing |
| `CODE_SERVER_VERSION` | Keeps the installed version; a fresh install defaults to `4.143.1`; an explicit value installs that version |
| `CODE_SERVER_SHA256` | When choosing another version, the official `.deb` SHA-256 for that version and architecture |

For example, to create a dedicated account on a plain VPS and reach it only through SSH:

```bash
CODE_SERVER_USER=coder CODE_SERVER_BIND=127.0.0.1 CODE_SERVER_PUBLISH=no bash install-code-server.sh
```

When upgrading, specify the version and its official checksum explicitly; the script does not track the latest release automatically and does not require the target host to reach the GitHub API.

The account home, project directory and existing editor data directory must be absolute paths without spaces or characters that are special to systemd.

## Re-running and existing configuration

Re-running preserves the password, extensions, project files and other editor settings, and ensures automatic forwarding is enabled. Settings may contain JSONC comments and trailing commas; they are normalized to JSON when written back. The first time an existing configuration is rewritten, one `.before-code-server-setup` backup is kept for YAML and one for editor settings; later runs do not accumulate more backups.

If the configuration and package are unchanged, the script does not restart the running service. It exits with an error when a port is occupied by another service, a settings file is malformed, or a TLS configuration must be preserved, so those configurations are not overwritten.

The systemd override managed by the script is:

```text
/etc/systemd/system/code-server@<username>.service.d/zz-code-server-setup.conf
```

If other custom systemd overrides already exist, inspect the effective configuration with `systemctl cat code-server@<username>.service`.

Maintenance commands for the default InstaBox account:

```bash
systemctl status code-server@user.service
sudo systemctl restart code-server@user.service
sudo journalctl -u code-server@user.service -n 50 --no-pager
cat /data/home/.config/code-server/access.json
```

For other accounts, use the service name and login file path printed when the installation finished.

## Storage use

Measured on Debian 13 amd64 in this environment:

| Item | Size and location |
| --- | --- |
| code-server program | About 676 MiB in `/usr/lib/code-server`, on the system disk |
| Initial configuration, editor data and logs | About 3 MiB under `/data/home` |
| OpenAI extension installed later | About 621 MiB; with it, the code-server user directory is about 624 MiB |
| Downloaded packages and test temporary files | Removed after installation and verification |

This InstaBox machine has a 16 GiB system disk and a separate 20 GiB persistent `/data` disk. At the final check, the system disk had about 9.9 GiB free, `/data` used about 854 MiB in total with about 19 GiB free. The extension package cache is almost empty, so there is currently no need to trim built-in language support, installed extensions or runtime libraries.

The installation script uses the Debian package manager to maintain the program, and downloaded files are removed with the temporary install directory. Later growth comes mainly from project dependencies, extensions, build outputs and container images, and can be managed according to each project's needs.

## Verification scope

Verified on Debian 13 amd64 with a temporary account and a real systemd service: first-time configuration and password login, repeated runs, password preservation, JSONC settings merging, keeping the service PID when nothing changed, port conflict protection and protection against malformed settings files. It was also run twice as a normal user on an existing InstaBox machine, verifying passwordless sudo, preservation of the original password and public address, and that repeated runs did not restart the service. The editor terminal, automatic port discovery, HTTP/WebSocket proxying and login protection were also verified in the actual deployment.

ARM64 uses the official published SHA-256 but has not been tested on an ARM64 host. The script does not support ordinary containers without a running systemd.
