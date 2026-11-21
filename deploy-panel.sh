#!/bin/sh
# One-command Cloudflare deploy for InstaShit Panel.
#
#   sh deploy-panel.sh
#
# The script checks Node.js, installs dependencies, logs in to Cloudflare,
# creates or reuses a D1 database, writes a throwaway deploy config, builds the
# panel and publishes the Worker. Nothing secret is written into the repository.
#
# Non-interactive use:
#   PANEL_NAME=instashit-panel \
#   PANEL_D1_NAME=instashit-db \
#   CLOUDFLARE_API_TOKEN=... \
#   sh deploy-panel.sh
#
# Reuse an existing database by ID:
#   PANEL_D1_ID=00000000-0000-0000-0000-000000000000 sh deploy-panel.sh
set -u

HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
NAME=${PANEL_NAME:-instashit-panel}
DB_NAME=${PANEL_D1_NAME:-instashit-db}
DB_ID=${PANEL_D1_ID:-}
CONFIG=.wrangler.deploy.json
DEPLOY_LOG=
SKIP_INSTALL=${PANEL_SKIP_INSTALL:-0}
SKIP_BUILD=${PANEL_SKIP_BUILD:-0}
DRY_RUN=${PANEL_DRY_RUN:-0}

say() { printf '%s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
have_tty() { ( : </dev/tty ) 2>/dev/null; }

ask() {
	ANSWER=${2:-}
	have_tty || return 0
	printf '%s [%s]: ' "$1" "$ANSWER" >/dev/tty
	IFS= read -r reply </dev/tty || reply=
	[ -n "$reply" ] && ANSWER=$reply
	return 0
}

confirm() {
	ANSWER=${2:-y}
	have_tty || return 0
	printf '%s [%s]: ' "$1" "$ANSWER" >/dev/tty
	IFS= read -r reply </dev/tty || reply=
	[ -n "$reply" ] && ANSWER=$reply
	case $ANSWER in
		y|Y|yes|YES) return 0 ;;
		*) return 1 ;;
	esac
}

case ${1:-} in
	-h|--help)
		say "Usage: sh deploy-panel.sh"
		say ""
		say "Prompts for a Worker name and a D1 database, then deploys."
		say ""
		say "Environment:"
		say "  PANEL_NAME            Worker name (default: instashit-panel)"
		say "  PANEL_D1_NAME         D1 database name (default: instashit-db)"
		say "  PANEL_D1_ID           Existing D1 database UUID; skips create/list"
		say "  CLOUDFLARE_API_TOKEN  API token for non-interactive deploys"
		say "  CLOUDFLARE_ACCOUNT_ID Account ID when the token can see several"
		say "  PANEL_SKIP_INSTALL=1  Do not run npm ci"
		say "  PANEL_SKIP_BUILD=1    Do not run npm run build"
		say "  PANEL_DRY_RUN=1       Prepare and build, but do not deploy"
		exit 0
		;;
esac

say "InstaShit Panel · Cloudflare deploy"
say ""

if [ -n "${TERMUX_VERSION:-}" ] || [ "${PREFIX:-}" = "/data/data/com.termux/files/usr" ]; then
	die "Termux/Android cannot run the Cloudflare Workers runtime (workerd). Deploy from Linux, macOS, WSL or Cloudflare Workers Builds. See docs/DEPLOY.md."
fi

cd "$HERE" || die "cannot enter $HERE"
[ -f package.json ] || die "package.json not found in $HERE"
[ -f wrangler.jsonc ] || die "wrangler.jsonc not found in $HERE"

# ---------------------------------------------------------------- Node.js --
command -v node >/dev/null 2>&1 || die "Node.js 22.12+ is required. Install it from https://nodejs.org/ and rerun."
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=12)?0:1)' \
	|| die "Node.js 22.12+ is required (found $(node --version))."
command -v npm >/dev/null 2>&1 || die "npm was not found. Reinstall Node.js with npm."
say "Node.js     $(node --version)"

# --------------------------------------------------------------- packages --
if [ "$SKIP_INSTALL" != "1" ]; then
	if [ ! -x node_modules/.bin/wrangler ] && [ ! -f node_modules/wrangler/bin/wrangler.js ]; then
		say "Installing dependencies (npm ci)..."
		if [ -f package-lock.json ]; then
			npm ci || die "npm ci failed. Fix the error above, or run npm install and retry."
		else
			npm install || die "npm install failed. Fix the error above and retry."
		fi
	fi
fi

if [ -f node_modules/wrangler/bin/wrangler.js ]; then
	WRANGLER=local
elif command -v wrangler >/dev/null 2>&1; then
	WRANGLER=global
else
	WRANGLER=npx
fi

run_wrangler() {
	case $WRANGLER in
		local) node node_modules/wrangler/bin/wrangler.js "$@" ;;
		global) wrangler "$@" ;;
		npx) npx --yes wrangler@4 "$@" ;;
	esac
}

# ------------------------------------------------------------------ login --
if ! run_wrangler whoami >/dev/null 2>&1; then
	if [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
		die "Cloudflare rejected CLOUDFLARE_API_TOKEN. Check that it can edit Workers and D1 for the account, then retry."
	fi
	if ! have_tty; then
		die "Not logged in to Cloudflare. Run 'npx wrangler login' once, or set CLOUDFLARE_API_TOKEN."
	fi
	say ""
	say "A browser will open so you can authorise Wrangler."
	run_wrangler login || die "Cloudflare login failed. Run 'npx wrangler login' and retry."
fi
say "Cloudflare  logged in"

# --------------------------------------------------------------------- D1 --
DB_ID_TMP=$DB_ID
DB_ID=

find_db() {
	LIST=$(run_wrangler d1 list --json 2>/dev/null) || return 1
	[ -n "$LIST" ] || return 1
	printf '%s' "$LIST" | node -e '
		let input = "";
		process.stdin.on("data", chunk => { input += chunk; });
		process.stdin.on("end", () => {
			try {
				const rows = JSON.parse(input);
				const match = rows.find(row => row && row.name === process.argv[1]);
				if (match) process.stdout.write(match.uuid || match.id || "");
			} catch {}
		});
	' "$DB_NAME"
}

say ""
if [ -n "$DB_ID_TMP" ]; then
	DB_ID=$DB_ID_TMP
	say "D1 database  ${DB_ID} (from PANEL_D1_ID)"
else
	ask "D1 database name" "$DB_NAME"
	DB_NAME=$ANSWER
	say "Looking for D1 database '$DB_NAME'..."
	DB_ID=$(find_db || true)
	if [ -z "$DB_ID" ]; then
		say "No database named '$DB_NAME' was found."
		if ! have_tty; then
			die "Create it in Cloudflare → D1, then rerun with PANEL_D1_ID=<uuid>, or set CLOUDFLARE_API_TOKEN and run interactively."
		fi
		say ""
		say "Create it in Cloudflare → Storage & databases → D1, or let this script create it now."
		if confirm "Create D1 database '$DB_NAME'?" y; then
			CREATE_OUT=$(run_wrangler d1 create "$DB_NAME" 2>&1) || {
				printf '%s\n' "$CREATE_OUT" >&2
				die "Could not create '$DB_NAME'. Create it in the dashboard and rerun with PANEL_D1_ID=<uuid>."
			}
			printf '%s\n' "$CREATE_OUT"
			DB_ID=$(find_db || true)
			if [ -z "$DB_ID" ]; then
				DB_ID=$(printf '%s\n' "$CREATE_OUT" | sed -n 's/.*database_id[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
			fi
		fi
	fi
	[ -n "$DB_ID" ] || die "No D1 database selected. Create one in the dashboard, then rerun with PANEL_D1_ID=<uuid>."
	say "D1 database  $DB_NAME · $DB_ID"
fi

# --------------------------------------------------------- worker name ------
if [ -z "${PANEL_NAME:-}" ] && have_tty; then
	ask "Worker name" "$NAME"
	NAME=$ANSWER
fi
[ -n "$NAME" ] || die "Worker name cannot be empty."

# ------------------------------------------------------- deploy config ------
say ""
say "Writing $CONFIG..."
PANEL_NAME=$NAME PANEL_DB_NAME=$DB_NAME PANEL_DB_ID=$DB_ID PANEL_CONFIG=$CONFIG \
	node tools/deploy-config.mjs >/dev/null || die "Could not generate the deploy config."

# ------------------------------------------------------------------ build --
if [ "$SKIP_BUILD" != "1" ]; then
	say "Building the panel..."
	npm run build || die "Build failed. Fix the error above and retry."
else
	say "Skipping build (PANEL_SKIP_BUILD=1)."
fi

if [ "$DRY_RUN" = "1" ]; then
	say ""
	say "Dry run complete. Config written to $CONFIG; nothing was deployed."
	exit 0
fi

# ----------------------------------------------------------------- deploy --
say ""
say "Deploying Worker '$NAME'..."
DEPLOY_LOG=${TMPDIR:-/tmp}/instashit-panel-deploy.$$.log
if ! run_wrangler deploy --config "$CONFIG" >"$DEPLOY_LOG" 2>&1; then
	cat "$DEPLOY_LOG" >&2
	rm -f "$DEPLOY_LOG"
	die "Deploy failed. Check the Wrangler output above."
fi
cat "$DEPLOY_LOG"

URL=$(grep -Eo 'https://[^[:space:]]+' "$DEPLOY_LOG" | tail -n 1)
rm -f "$DEPLOY_LOG"

say ""
say "------------------------------------------------------------"
say "Deployed: $NAME"
if [ -n "$URL" ]; then
	say "URL:      $URL"
else
	say "Open Cloudflare → Workers & Pages → $NAME to find the URL."
fi
say ""
say "First run:"
say "  1. Open the URL and create the administrator (12+ character password)."
say "  2. Add an InstaBox account with a machines:write API key."
say "  3. Enable keepalive on a machine, or connect a Telegram bot."
say ""
say "The generated $CONFIG is local and ignored by Git."
say "Keep the administrator password and API keys out of the repository."
say "------------------------------------------------------------"
