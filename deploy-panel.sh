#!/bin/sh
# Interactive & CLI setup, deploy, and update script for InstaShit Panel.
#
#   sh deploy-panel.sh              # Interactive menu (TTY) or deploy (non-TTY)
#   sh deploy-panel.sh setup        # Guided setup: login, Worker name, D1 picker/create, deploy
#   sh deploy-panel.sh deploy       # Build & deploy using saved .wrangler.deploy.json
#   sh deploy-panel.sh update       # git pull, sync deps if lockfile changed, build & deploy
#   sh deploy-panel.sh login        # Cloudflare OAuth login (device code on Termux)
#   sh deploy-panel.sh status       # Show environment, auth, Worker, and D1 status
#   sh deploy-panel.sh termux       # Install, repair, or update wrangler-termux
#
# Non-interactive / CI use:
#   PANEL_NAME=instashit-panel \
#   PANEL_D1_NAME=instashit-db \
#   CLOUDFLARE_API_TOKEN=... \
#   sh deploy-panel.sh deploy --yes
#
# On Termux, ambient CLOUDFLARE_API_TOKEN is ignored by default so OAuth login
# works cleanly. Pass --use-api-token or set WRANGLER_CLOUDFLARE_API_TOKEN to
# deploy with an API token on Termux.
set -u

HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
CONFIG=.wrangler.deploy.json
URL_CACHE=.wrangler/panel-url
LOCK_STAMP=node_modules/.panel-lock.sha256
WRANGLER_TERMUX_URL=https://github.com/samperez10/wrangler-termux/releases/latest/download/install.sh

# Avoid interrupting automated Wrangler calls with daily interactive prompts.
WRANGLER_TERMUX_NO_UPDATE_CHECK=1
export WRANGLER_TERMUX_NO_UPDATE_CHECK

COMMAND=
CLI_NAME=
CLI_DB_NAME=
CLI_DB_ID=
CLI_ACCOUNT_ID=
ENV_NAME=${PANEL_NAME:-}
ENV_DB_NAME=${PANEL_D1_NAME:-}
ENV_DB_ID=${PANEL_D1_ID:-}
ENV_ACCOUNT_ID=${CLOUDFLARE_ACCOUNT_ID:-}
SAVED_NAME=
SAVED_DB_NAME=
SAVED_DB_ID=
SAVED_ACCOUNT_ID=
SAVED_URL=

SKIP_INSTALL=${PANEL_SKIP_INSTALL:-0}
SKIP_BUILD=${PANEL_SKIP_BUILD:-0}
SKIP_WRANGLER_INSTALL=${PANEL_SKIP_WRANGLER_INSTALL:-0}
DRY_RUN=${PANEL_DRY_RUN:-0}
NO_PULL=0
USE_API_TOKEN=0
AUTO_YES=0

TERMUX=0
if [ -n "${TERMUX_VERSION:-}" ] || [ "${PREFIX:-}" = "/data/data/com.termux/files/usr" ]; then
	TERMUX=1
fi

WRANGLER=
WHOAMI_OUT=
WHOAMI_AUTH=
WHOAMI_ACCOUNTS=
D1_ROWS=
NAME=
DB_NAME=
DB_ID=
ACCOUNT_ID=
TMP_URL_FILE=

cleanup() {
	[ -n "${TMP_URL_FILE:-}" ] && rm -f "$TMP_URL_FILE"
}
abort_signal() {
	cleanup
	printf '\nCancelled.\n' >&2
	exit 130
}
trap cleanup EXIT
trap abort_signal INT TERM HUP

say() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
have_tty() { [ -t 0 ] && ( : </dev/tty ) 2>/dev/null; }

usage() {
	cat <<'EOF'
Usage: sh deploy-panel.sh [command] [options]

Commands:
  (none)                  Open interactive menu on a TTY, or run 'deploy' non-interactively
  setup                   Guided setup/reconfigure: auth, account, Worker name, D1 picker/create, deploy
  deploy                  Build and deploy (reuses saved .wrangler.deploy.json when present)
  update                  Pull latest Git updates, sync dependencies if lockfile changed, build & deploy
  login                   Log in to Cloudflare via OAuth (device code on Termux)
  status                  Show Git, Node, Wrangler, Cloudflare auth, and saved Worker/D1 status
  termux                  Install, repair, or update wrangler-termux (Termux only)

Options:
  --name <worker>         Worker name (default: saved config or instashit-panel)
  --db <d1-name>          D1 database name (default: saved config or instashit-db)
  --db-id <uuid>          Existing D1 database UUID; skips create/picker
  --account-id <id>       Cloudflare account ID (saved to .wrangler.deploy.json)
  --dry-run               Prepare config and build, but do not deploy
  --skip-install          Skip npm dependency install/sync
  --skip-build            Skip TypeScript check and Vite build
  --no-pull               Skip 'git pull' during 'update'
  --use-api-token         On Termux, opt in to using ambient CLOUDFLARE_API_TOKEN
  -y, --yes               Accept defaults without interactive prompts
  -h, --help              Show this help

Environment variables:
  PANEL_NAME                      Same as --name
  PANEL_D1_NAME                   Same as --db
  PANEL_D1_ID                     Same as --db-id
  CLOUDFLARE_ACCOUNT_ID           Same as --account-id
  CLOUDFLARE_API_TOKEN            API token (desktop/CI; on Termux requires --use-api-token)
  WRANGLER_CLOUDFLARE_API_TOKEN   Wrangler-only API token on Termux
  WRANGLER_TERMUX_USE_API_TOKEN=1 Opt in to CLOUDFLARE_API_TOKEN on Termux
  PANEL_SKIP_INSTALL=1            Same as --skip-install
  PANEL_SKIP_BUILD=1              Same as --skip-build
  PANEL_SKIP_WRANGLER_INSTALL=1   Do not auto-install wrangler-termux
  PANEL_DRY_RUN=1                 Same as --dry-run

Credits: xnote12
EOF
}

parse_args() {
	while [ "$#" -gt 0 ]; do
		case "$1" in
			setup|deploy|update|login|status|termux)
				[ -z "$COMMAND" ] || die "unexpected extra command: $1"
				COMMAND=$1
				;;
			--name)
				shift
				[ "$#" -gt 0 ] || die "--name requires a value"
				CLI_NAME=$1
				;;
			--name=*) CLI_NAME=${1#--name=} ;;
			--db|--db-name)
				shift
				[ "$#" -gt 0 ] || die "--db requires a value"
				CLI_DB_NAME=$1
				;;
			--db=*) CLI_DB_NAME=${1#--db=} ;;
			--db-name=*) CLI_DB_NAME=${1#--db-name=} ;;
			--db-id)
				shift
				[ "$#" -gt 0 ] || die "--db-id requires a value"
				CLI_DB_ID=$1
				;;
			--db-id=*) CLI_DB_ID=${1#--db-id=} ;;
			--account-id)
				shift
				[ "$#" -gt 0 ] || die "--account-id requires a value"
				CLI_ACCOUNT_ID=$1
				;;
			--account-id=*) CLI_ACCOUNT_ID=${1#--account-id=} ;;
			--dry-run) DRY_RUN=1 ;;
			--skip-install) SKIP_INSTALL=1 ;;
			--skip-build) SKIP_BUILD=1 ;;
			--no-pull) NO_PULL=1 ;;
			--use-api-token) USE_API_TOKEN=1 ;;
			-y|--yes) AUTO_YES=1 ;;
			-h|--help) usage; exit 0 ;;
			*) die "unknown argument: $1 (run with --help for usage)" ;;
		esac
		shift
	done
}

prompt_line() {
	PROMPT_TEXT=$1
	PROMPT_DEFAULT=${2:-}
	if ! have_tty || [ "$AUTO_YES" = "1" ]; then
		REPLY=$PROMPT_DEFAULT
		return 0
	fi
	if [ -n "$PROMPT_DEFAULT" ]; then
		printf '%s [%s]: ' "$PROMPT_TEXT" "$PROMPT_DEFAULT" >/dev/tty
	else
		printf '%s: ' "$PROMPT_TEXT" >/dev/tty
	fi
	if ! IFS= read -r REPLY </dev/tty; then
		printf '\nCancelled.\n' >&2
		exit 130
	fi
	[ -n "$REPLY" ] || REPLY=$PROMPT_DEFAULT
}

confirm() {
	ANSWER=${2:-y}
	if ! have_tty || [ "$AUTO_YES" = "1" ]; then
		case "$ANSWER" in
			y|Y|yes|YES) return 0 ;;
			*) return 1 ;;
		esac
	fi
	printf '%s [%s]: ' "$1" "$ANSWER" >/dev/tty
	if ! IFS= read -r reply </dev/tty; then
		printf '\nCancelled.\n' >&2
		exit 130
	fi
	[ -n "$reply" ] && ANSWER=$reply
	case "$ANSWER" in
		y|Y|yes|YES) return 0 ;;
		*) return 1 ;;
	esac
}

ensure_repo_root() {
	cd "$HERE" || die "cannot enter $HERE"
	[ -f package.json ] || die "package.json not found in $HERE"
	[ -f wrangler.jsonc ] || die "wrangler.jsonc not found in $HERE"
	[ -f tools/deploy-config.mjs ] || die "tools/deploy-config.mjs not found in $HERE"
}

check_node() {
	command -v node >/dev/null 2>&1 || die "Node.js 22.12+ is required. Install it from https://nodejs.org/ and rerun."
	node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=12)?0:1)' \
		|| die "Node.js 22.12+ is required (found $(node --version))."
	command -v npm >/dev/null 2>&1 || die "npm was not found. Reinstall Node.js with npm."
}

load_saved_config() {
	SAVED_NAME=
	SAVED_DB_NAME=
	SAVED_DB_ID=
	SAVED_ACCOUNT_ID=
	SAVED_URL=
	if [ -f "$CONFIG" ] && command -v node >/dev/null 2>&1; then
		SAVED_VARS=$(node tools/deploy-config.mjs --read "$CONFIG" 2>/dev/null || true)
		[ -n "$SAVED_VARS" ] && eval "$SAVED_VARS"
	fi
	load_saved_url "$SAVED_NAME"
}

save_deploy_url() {
	[ -n "${1:-}" ] && [ -n "${2:-}" ] || return 0
	mkdir -p .wrangler
	printf '%s\t%s\n' "$1" "$2" > "$URL_CACHE"
}

load_saved_url() {
	SAVED_URL=
	[ -f "$URL_CACHE" ] || return 0
	U_LINE=$(head -n 1 "$URL_CACHE" 2>/dev/null || true)
	U_WORKER=$(printf '%s\n' "$U_LINE" | cut -f1)
	U_VAL=$(printf '%s\n' "$U_LINE" | cut -f2)
	if [ -n "$U_VAL" ] && { [ -z "${1:-}" ] || [ "$U_WORKER" = "$1" ]; }; then
		SAVED_URL=$U_VAL
	fi
}

termux_wrangler_healthy() {
	command -v wrangler >/dev/null 2>&1 || return 1
	[ -f "${PREFIX:-/data/data/com.termux/files/usr}/libexec/wrangler-termux/preload.cjs" ] && return 0
	# Accept older wrangler-termux installs that patched workerd/lib/main.js directly.
	ROOT=$(npm root -g 2>/dev/null || true)
	[ -n "$ROOT" ] || return 1
	MAIN=$(find "$ROOT" -path '*/workerd/lib/main.js' -type f -print -quit 2>/dev/null || true)
	[ -n "$MAIN" ] && grep -q 'termux-patch' "$MAIN" 2>/dev/null
}

install_wrangler_termux() {
	FORCE_FLAG=${1:-0}
	LOCAL_INSTALLER="$HERE/../wrangler-termux/install.sh"
	USE_LOCAL=0

	if [ -f "$LOCAL_INSTALLER" ]; then
		if [ "${PANEL_LOCAL_WRANGLER_TERMUX:-0}" = "1" ]; then
			USE_LOCAL=1
		elif have_tty && [ "$AUTO_YES" != "1" ]; then
			if confirm "Found local ../wrangler-termux/install.sh. Run the local installer?" y; then
				USE_LOCAL=1
			fi
		fi
	fi

	if [ "$USE_LOCAL" = "1" ]; then
		say "Running local wrangler-termux installer ($LOCAL_INSTALLER)..."
		if [ "$FORCE_FLAG" = "1" ]; then
			sh "$LOCAL_INSTALLER" --force || die "Local wrangler-termux installation failed."
		else
			sh "$LOCAL_INSTALLER" || die "Local wrangler-termux installation failed."
		fi
		return 0
	fi

	say "Installing Wrangler for Termux from GitHub..."
	if ! command -v curl >/dev/null 2>&1; then
		pkg install -y curl || die "Install curl with: pkg install -y curl"
	fi
	TMP_INSTALLER=$(mktemp "${TMPDIR:-/tmp}/wrangler-termux-install.XXXXXX")
	if ! curl -fsSL --retry 3 -o "$TMP_INSTALLER" "$WRANGLER_TERMUX_URL"; then
		rm -f "$TMP_INSTALLER"
		die "Could not download wrangler-termux installer. Run manually:
  curl -fsSL $WRANGLER_TERMUX_URL | sh"
	fi
	if [ "$FORCE_FLAG" = "1" ]; then
		sh "$TMP_INSTALLER" --force || { rm -f "$TMP_INSTALLER"; die "wrangler-termux installation failed."; }
	else
		sh "$TMP_INSTALLER" || { rm -f "$TMP_INSTALLER"; die "wrangler-termux installation failed."; }
	fi
	rm -f "$TMP_INSTALLER"
}

ensure_tooling() {
	if [ "$TERMUX" = "1" ]; then
		say "Platform    Termux/Android"
		if [ "$SKIP_WRANGLER_INSTALL" != "1" ] && ! termux_wrangler_healthy; then
			say "Setting up Wrangler for Termux (runtime workerd shim and device-code login)..."
			install_wrangler_termux 0
		fi
		command -v wrangler >/dev/null 2>&1 || die "wrangler is not installed. Run: sh deploy-panel.sh termux"
		WRANGLER=global
	fi

	check_node
	say "Node.js     $(node --version)"

	if [ -z "$WRANGLER" ]; then
		if [ -f node_modules/wrangler/bin/wrangler.js ]; then
			WRANGLER=local
		elif command -v wrangler >/dev/null 2>&1; then
			WRANGLER=global
		else
			WRANGLER=npx
		fi
	fi

	WRANGLER_VER=$(run_wrangler --version 2>/dev/null | sed '/^[[:space:]]*$/d; /^─/d' | head -n 1 | sed 's/^[[:space:]]*//' || true)
	[ -n "$WRANGLER_VER" ] && say "Wrangler    $WRANGLER_VER"
}

run_wrangler() {
	case "$WRANGLER" in
		local) node node_modules/wrangler/bin/wrangler.js "$@" ;;
		global) wrangler "$@" ;;
		npx) npx --yes wrangler@4 "$@" ;;
		*) die "Wrangler runner is not initialized." ;;
	esac
}

termux_token_active() {
	[ -n "${WRANGLER_CLOUDFLARE_API_TOKEN:-}" ] && return 0
	[ "${WRANGLER_TERMUX_USE_API_TOKEN:-0}" = "1" ] && [ -n "${CLOUDFLARE_API_TOKEN:-}" ] && return 0
	return 1
}

configure_auth_env() {
	if [ "$TERMUX" = "1" ] && [ "$USE_API_TOKEN" = "1" ]; then
		WRANGLER_TERMUX_USE_API_TOKEN=1
		export WRANGLER_TERMUX_USE_API_TOKEN
	fi
}

run_oauth_login() {
	if [ "$TERMUX" = "1" ]; then
		say ""
		say "Starting Cloudflare device-code login. Open the printed URL and enter the code."
		if [ -f "${PREFIX:-/data/data/com.termux/files/usr}/bin/wrangler" ] && \
			grep -q 'use_default_device' "${PREFIX:-/data/data/com.termux/files/usr}/bin/wrangler" 2>/dev/null; then
			wrangler login || die "Cloudflare login failed. Run 'wrangler login' and retry."
		elif command -v wrangler-login >/dev/null 2>&1; then
			wrangler-login || die "Cloudflare login failed. Run 'wrangler login' and retry."
		else
			wrangler login --device --browser false || die "Cloudflare login failed. Run 'wrangler login --device --browser false' and retry."
		fi
	else
		say ""
		say "A browser will open so you can authorise Wrangler."
		run_wrangler login || die "Cloudflare login failed. Run 'npx wrangler login' and retry."
	fi
}

parse_whoami_output() {
	WHOAMI_AUTH=
	WHOAMI_ACCOUNTS=
	PARSED=$(printf '%s\n' "$WHOAMI_OUT" | node tools/deploy-config.mjs --parse-whoami 2>/dev/null || true)
	WHOAMI_AUTH=$(printf '%s\n' "$PARSED" | sed -n 's/^AUTH	//p' | head -n 1)
	WHOAMI_ACCOUNTS=$(printf '%s\n' "$PARSED" | sed -n 's/^ACCOUNT	//p')
}

ensure_auth() {
	configure_auth_env

	if [ "$TERMUX" = "1" ] && ! termux_token_active && [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
		say "Auth        OAuth (ignoring ambient CLOUDFLARE_API_TOKEN; pass --use-api-token to opt in)"
	fi

	WHOAMI_OUT=$(run_wrangler whoami 2>&1)
	WHOAMI_CODE=$?
	if [ "$WHOAMI_CODE" -ne 0 ] || printf '%s' "$WHOAMI_OUT" | grep -qi 'not authenticated\|You are not logged in'; then
		if [ "$TERMUX" = "1" ]; then
			if termux_token_active; then
				die "Cloudflare rejected the configured API token. Check Workers Scripts: Edit and D1: Edit scopes, or unset it to use OAuth."
			fi
			if ! have_tty; then
				die "Not logged in to Cloudflare. Run 'wrangler login' once, or set WRANGLER_CLOUDFLARE_API_TOKEN."
			fi
			run_oauth_login
		else
			if [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
				die "Cloudflare rejected CLOUDFLARE_API_TOKEN. Check that it can edit Workers and D1 for the account, then retry."
			fi
			if ! have_tty; then
				die "Not logged in to Cloudflare. Run 'npx wrangler login' once, or set CLOUDFLARE_API_TOKEN."
			fi
			run_oauth_login
		fi
		WHOAMI_OUT=$(run_wrangler whoami 2>&1) || die "Could not verify Cloudflare login with 'wrangler whoami'."
	fi

	parse_whoami_output
	if [ -n "$WHOAMI_AUTH" ]; then
		say "Cloudflare  $WHOAMI_AUTH"
	else
		say "Cloudflare  logged in"
	fi
}

resolve_account() {
	INTERACTIVE_SETUP=$1
	ACCOUNT_ID=
	if [ -n "$CLI_ACCOUNT_ID" ]; then
		ACCOUNT_ID=$CLI_ACCOUNT_ID
	elif [ -n "$ENV_ACCOUNT_ID" ]; then
		ACCOUNT_ID=$ENV_ACCOUNT_ID
	elif [ -n "$SAVED_ACCOUNT_ID" ]; then
		ACCOUNT_ID=$SAVED_ACCOUNT_ID
	fi

	ACC_COUNT=0
	if [ -n "$WHOAMI_ACCOUNTS" ]; then
		ACC_COUNT=$(printf '%s\n' "$WHOAMI_ACCOUNTS" | grep -c . || true)
	fi

	if [ "$ACC_COUNT" -eq 1 ]; then
		ONLY_NAME=$(printf '%s\n' "$WHOAMI_ACCOUNTS" | cut -f1)
		ONLY_ID=$(printf '%s\n' "$WHOAMI_ACCOUNTS" | cut -f2)
		say "Account     $ONLY_NAME ($ONLY_ID)"
		[ -n "$ACCOUNT_ID" ] && export CLOUDFLARE_ACCOUNT_ID="$ACCOUNT_ID"
		return 0
	fi

	if [ "$ACC_COUNT" -gt 1 ]; then
		if [ -z "$ACCOUNT_ID" ] || [ "$INTERACTIVE_SETUP" = "1" ]; then
			if have_tty && [ "$AUTO_YES" != "1" ]; then
				say ""
				say "Cloudflare accounts:"
				IDX=0
				DEFAULT_IDX=1
				while IFS='	' read -r A_NAME A_ID; do
					[ -n "$A_ID" ] || continue
					IDX=$((IDX + 1))
					TAG=
					if [ "$A_ID" = "$ACCOUNT_ID" ]; then
						TAG='  [current]'
						DEFAULT_IDX=$IDX
					fi
					say "  $IDX) $A_NAME  ($A_ID)$TAG"
				done <<EOF
$WHOAMI_ACCOUNTS
EOF
				say "  q) Cancel"
				while :; do
					prompt_line "Select Cloudflare account" "$DEFAULT_IDX"
					PICK=$REPLY
					case "$PICK" in
						q|Q|quit|cancel) say "Cancelled."; exit 0 ;;
					esac
					if printf '%s' "$PICK" | grep -Eq '^[0-9]+$' && [ "$PICK" -ge 1 ] && [ "$PICK" -le "$ACC_COUNT" ]; then
						ACCOUNT_ID=$(printf '%s\n' "$WHOAMI_ACCOUNTS" | sed -n "${PICK}p" | cut -f2)
						break
					fi
					warn "Enter a number between 1 and $ACC_COUNT, or 'q' to cancel."
				done
			elif [ -z "$ACCOUNT_ID" ]; then
				die "Multiple Cloudflare accounts found. Pass --account-id <id> or set CLOUDFLARE_ACCOUNT_ID."
			fi
		fi
		if [ -n "$ACCOUNT_ID" ]; then
			CLOUDFLARE_ACCOUNT_ID=$ACCOUNT_ID
			export CLOUDFLARE_ACCOUNT_ID
			say "Account     $ACCOUNT_ID"
		fi
	elif [ -n "$ACCOUNT_ID" ]; then
		CLOUDFLARE_ACCOUNT_ID=$ACCOUNT_ID
		export CLOUDFLARE_ACCOUNT_ID
		say "Account     $ACCOUNT_ID"
	fi
}

fetch_d1_rows() {
	D1_RAW=$(run_wrangler d1 list --json 2>/dev/null || true)
	if [ -n "$D1_RAW" ]; then
		D1_ROWS=$(printf '%s' "$D1_RAW" | node tools/deploy-config.mjs --parse-d1-list 2>/dev/null || true)
	else
		D1_ROWS=
	fi
}

d1_find_id_by_name() {
	[ -n "$D1_ROWS" ] || return 0
	printf '%s\n' "$D1_ROWS" | awk -F '\t' -v target="$1" '$1 == target { print $2; exit }'
}

d1_find_name_by_id() {
	[ -n "$D1_ROWS" ] || return 0
	printf '%s\n' "$D1_ROWS" | awk -F '\t' -v target="$1" 'tolower($2) == tolower(target) { print $1; exit }'
}

create_d1_database() {
	NEW_DB_NAME=$1
	node tools/deploy-config.mjs --validate-db "$NEW_DB_NAME" || return 1
	say "Creating D1 database '$NEW_DB_NAME'..."
	CREATE_OUT=$(run_wrangler d1 create "$NEW_DB_NAME" 2>&1) || {
		printf '%s\n' "$CREATE_OUT" >&2
		return 1
	}
	printf '%s\n' "$CREATE_OUT"
	CREATED_ID=$(printf '%s\n' "$CREATE_OUT" | node tools/deploy-config.mjs --parse-d1-create 2>/dev/null || true)
	if [ -z "$CREATED_ID" ]; then
		fetch_d1_rows
		CREATED_ID=$(d1_find_id_by_name "$NEW_DB_NAME")
	fi
	[ -n "$CREATED_ID" ] || return 1
	DB_NAME=$NEW_DB_NAME
	DB_ID=$CREATED_ID
	return 0
}

choose_d1_interactive() {
	DEFAULT_DB_NAME=$1
	CURRENT_DB_ID=${2:-}

	while :; do
		say ""
		DB_COUNT=0
		if [ -n "$D1_ROWS" ]; then
			DB_COUNT=$(printf '%s\n' "$D1_ROWS" | grep -c . || true)
		fi

		DEFAULT_CHOICE=n
		if [ "$DB_COUNT" -gt 0 ]; then
			say "Existing D1 databases in your Cloudflare account:"
			IDX=0
			while IFS='	' read -r R_NAME R_ID; do
				[ -n "$R_ID" ] || continue
				IDX=$((IDX + 1))
				TAG=
				if [ -n "$CURRENT_DB_ID" ] && [ "$R_ID" = "$CURRENT_DB_ID" ]; then
					TAG='  [current]'
					DEFAULT_CHOICE=$IDX
				elif [ "$DEFAULT_CHOICE" = "n" ] && [ "$R_NAME" = "$DEFAULT_DB_NAME" ]; then
					TAG='  [match]'
					DEFAULT_CHOICE=$IDX
				fi
				say "  $IDX) $R_NAME  ($R_ID)$TAG"
			done <<EOF
$D1_ROWS
EOF
		else
			say "No existing D1 databases were found in this Cloudflare account."
		fi
		say "  n) Create a new D1 database"
		say "  m) Enter an existing D1 UUID manually"
		say "  q) Cancel"

		prompt_line "Choose a D1 database" "$DEFAULT_CHOICE"
		CHOICE=$REPLY

		case "$CHOICE" in
			q|Q|quit|cancel)
				say "Cancelled."
				exit 0
				;;
			n|N)
				while :; do
					prompt_line "New D1 database name (not 'DB')" "$DEFAULT_DB_NAME"
					CANDIDATE=$REPLY
					if ! node tools/deploy-config.mjs --validate-db "$CANDIDATE"; then
						continue
					fi
					EXISTING_ID=$(d1_find_id_by_name "$CANDIDATE")
					if [ -n "$EXISTING_ID" ]; then
						say "D1 database '$CANDIDATE' already exists ($EXISTING_ID)."
						if confirm "Reuse existing database '$CANDIDATE'?" y; then
							DB_NAME=$CANDIDATE
							DB_ID=$EXISTING_ID
							return 0
						fi
						continue
					fi
					if create_d1_database "$CANDIDATE"; then
						return 0
					fi
					warn "Could not create '$CANDIDATE'. Try another name or pick an existing database."
					break
				done
				;;
			m|M)
				while :; do
					prompt_line "Existing D1 database UUID" "$CURRENT_DB_ID"
					CAND_ID=$REPLY
					node tools/deploy-config.mjs --validate-uuid "$CAND_ID" || continue
					MATCH_NAME=$(d1_find_name_by_id "$CAND_ID")
					if [ -n "$MATCH_NAME" ]; then
						DB_NAME=$MATCH_NAME
						DB_ID=$CAND_ID
						return 0
					fi
					prompt_line "D1 database name for $CAND_ID" "$DEFAULT_DB_NAME"
					CAND_NAME=$REPLY
					node tools/deploy-config.mjs --validate-db "$CAND_NAME" || continue
					DB_NAME=$CAND_NAME
					DB_ID=$CAND_ID
					return 0
				done
				;;
			*)
				if printf '%s' "$CHOICE" | grep -Eq '^[0-9]+$' && [ "$CHOICE" -ge 1 ] && [ "$CHOICE" -le "$DB_COUNT" ]; then
					LINE=$(printf '%s\n' "$D1_ROWS" | sed -n "${CHOICE}p")
					DB_NAME=$(printf '%s\n' "$LINE" | cut -f1)
					DB_ID=$(printf '%s\n' "$LINE" | cut -f2)
					return 0
				fi
				warn "Invalid choice '$CHOICE'. Enter a number, 'n', 'm', or 'q' to cancel."
				;;
		esac
	done
}

resolve_target() {
	INTERACTIVE_SETUP=$1

	EXPLICIT_NAME=
	[ -n "$ENV_NAME" ] && EXPLICIT_NAME=$ENV_NAME
	[ -n "$CLI_NAME" ] && EXPLICIT_NAME=$CLI_NAME

	EXPLICIT_DB_NAME=
	[ -n "$ENV_DB_NAME" ] && EXPLICIT_DB_NAME=$ENV_DB_NAME
	[ -n "$CLI_DB_NAME" ] && EXPLICIT_DB_NAME=$CLI_DB_NAME

	EXPLICIT_DB_ID=
	[ -n "$ENV_DB_ID" ] && EXPLICIT_DB_ID=$ENV_DB_ID
	[ -n "$CLI_DB_ID" ] && EXPLICIT_DB_ID=$CLI_DB_ID

	DEFAULT_NAME=${EXPLICIT_NAME:-${SAVED_NAME:-instashit-panel}}
	DEFAULT_DB_NAME=${EXPLICIT_DB_NAME:-${SAVED_DB_NAME:-instashit-db}}

	# Worker name
	if [ "$INTERACTIVE_SETUP" = "1" ] && [ -z "$EXPLICIT_NAME" ] && have_tty && [ "$AUTO_YES" != "1" ]; then
		say ""
		while :; do
			prompt_line "Worker name (or 'q' to cancel)" "$DEFAULT_NAME"
			case "$REPLY" in
				q|Q|quit|cancel) say "Cancelled."; exit 0 ;;
			esac
			NAME=$REPLY
			node tools/deploy-config.mjs --validate-worker "$NAME" && break
		done
	else
		NAME=$DEFAULT_NAME
		node tools/deploy-config.mjs --validate-worker "$NAME" || exit 1
	fi

	# D1 database
	say ""
	say "Checking Cloudflare D1 databases..."
	fetch_d1_rows

	DB_NAME=$DEFAULT_DB_NAME
	DB_ID=

	if [ -n "$EXPLICIT_DB_ID" ]; then
		node tools/deploy-config.mjs --validate-uuid "$EXPLICIT_DB_ID" || exit 1
		DB_ID=$EXPLICIT_DB_ID
		REAL_NAME=$(d1_find_name_by_id "$DB_ID")
		if [ -n "$REAL_NAME" ] && [ -z "$EXPLICIT_DB_NAME" ]; then
			DB_NAME=$REAL_NAME
		fi
		say "D1 database $DB_NAME · $DB_ID (explicit ID)"
	elif [ "$INTERACTIVE_SETUP" = "1" ] && [ -z "$EXPLICIT_DB_NAME" ] && have_tty && [ "$AUTO_YES" != "1" ]; then
		choose_d1_interactive "$DEFAULT_DB_NAME" "$SAVED_DB_ID"
		say "D1 database $DB_NAME · $DB_ID"
	elif [ -n "$SAVED_DB_ID" ] && [ -z "$EXPLICIT_DB_NAME" ]; then
		# Reuse saved D1 database if it still exists in the account (or if list was unavailable).
		VERIFIED_NAME=$(d1_find_name_by_id "$SAVED_DB_ID")
		if [ -n "$VERIFIED_NAME" ]; then
			DB_NAME=$VERIFIED_NAME
			DB_ID=$SAVED_DB_ID
			say "D1 database $DB_NAME · $DB_ID (saved)"
		elif [ -z "$D1_ROWS" ]; then
			DB_NAME=${SAVED_DB_NAME:-$DEFAULT_DB_NAME}
			DB_ID=$SAVED_DB_ID
			say "D1 database $DB_NAME · $DB_ID (saved)"
		else
			warn "Saved D1 database '$SAVED_DB_NAME' ($SAVED_DB_ID) was not found in this Cloudflare account."
			if have_tty && [ "$AUTO_YES" != "1" ]; then
				choose_d1_interactive "$DEFAULT_DB_NAME" ""
			else
				die "Run 'sh deploy-panel.sh setup' interactively or pass --db / --db-id."
			fi
		fi
	else
		MATCH_ID=$(d1_find_id_by_name "$DB_NAME")
		if [ -n "$MATCH_ID" ]; then
			DB_ID=$MATCH_ID
			say "D1 database $DB_NAME · $DB_ID"
		elif have_tty && [ "$AUTO_YES" != "1" ]; then
			if [ -n "$EXPLICIT_DB_NAME" ]; then
				say "No D1 database named '$DB_NAME' was found."
				if confirm "Create D1 database '$DB_NAME'?" y; then
					create_d1_database "$DB_NAME" || die "Could not create '$DB_NAME'."
				else
					choose_d1_interactive "$DB_NAME" "$SAVED_DB_ID"
				fi
			else
				choose_d1_interactive "$DB_NAME" "$SAVED_DB_ID"
			fi
			say "D1 database $DB_NAME · $DB_ID"
		elif [ "$AUTO_YES" = "1" ]; then
			create_d1_database "$DB_NAME" || die "Could not create '$DB_NAME'."
			say "D1 database $DB_NAME · $DB_ID"
		else
			die "No D1 database named '$DB_NAME' was found. Create it in Cloudflare -> D1, pass --db-id <uuid>, or rerun with --yes."
		fi
	fi

	say "Worker      $NAME"
}

ensure_dependencies() {
	if [ "$SKIP_INSTALL" = "1" ]; then
		say "Skipping dependency install (--skip-install)."
		return 0
	fi

	LOCK_HASH=$(node tools/deploy-config.mjs --lock-hash 2>/dev/null || true)
	STAMP_HASH=
	[ -f "$LOCK_STAMP" ] && STAMP_HASH=$(cat "$LOCK_STAMP" 2>/dev/null || true)

	NEED_INSTALL=0
	if [ ! -f node_modules/vite/bin/vite.js ] || [ ! -f node_modules/typescript/bin/tsc ]; then
		NEED_INSTALL=1
	elif [ -n "$LOCK_HASH" ] && [ -n "$STAMP_HASH" ] && [ "$LOCK_HASH" != "$STAMP_HASH" ]; then
		NEED_INSTALL=1
	elif [ -n "$LOCK_HASH" ] && [ -z "$STAMP_HASH" ]; then
		if [ -f node_modules/.package-lock.json ] && [ ! package-lock.json -nt node_modules/.package-lock.json ]; then
			printf '%s\n' "$LOCK_HASH" > "$LOCK_STAMP"
		else
			NEED_INSTALL=1
		fi
	fi

	if [ "$NEED_INSTALL" = "1" ]; then
		if [ "$TERMUX" = "1" ]; then
			say "Syncing dependencies (npm ci --ignore-scripts)..."
			if [ -f package-lock.json ]; then
				npm ci --ignore-scripts || die "npm ci failed. Fix the error above, or run npm install --ignore-scripts and retry."
			else
				npm install --ignore-scripts || die "npm install failed. Fix the error above and retry."
			fi
		else
			say "Syncing dependencies (npm ci)..."
			if [ -f package-lock.json ]; then
				npm ci || die "npm ci failed. Fix the error above, or run npm install and retry."
			else
				npm install || die "npm install failed. Fix the error above and retry."
			fi
		fi
		[ -n "$LOCK_HASH" ] && printf '%s\n' "$LOCK_HASH" > "$LOCK_STAMP"
	fi
}

write_config_build_and_deploy() {
	say ""
	say "Writing $CONFIG..."
	PANEL_NAME=$NAME PANEL_DB_NAME=$DB_NAME PANEL_DB_ID=$DB_ID PANEL_ACCOUNT_ID=$ACCOUNT_ID PANEL_CONFIG=$CONFIG \
		node tools/deploy-config.mjs >/dev/null || die "Could not generate $CONFIG."

	ensure_dependencies

	if [ "$SKIP_BUILD" != "1" ]; then
		say "Building the panel..."
		if [ "$TERMUX" = "1" ]; then
			# npm's shebang shims use /usr/bin/env, which Termux does not have.
			node node_modules/typescript/bin/tsc --noEmit || die "TypeScript check failed. Fix the error above and retry."
			node node_modules/vite/bin/vite.js build || die "Build failed. Fix the error above and retry."
		else
			npm run build || die "Build failed. Fix the error above and retry."
		fi
	else
		say "Skipping build (--skip-build)."
	fi

	if [ "$DRY_RUN" = "1" ]; then
		say ""
		say "Dry run complete. Config written to $CONFIG; nothing was deployed."
		return 0
	fi

	say ""
	say "Deploying Worker '$NAME'..."
	TMP_URL_FILE=$(mktemp "${TMPDIR:-/tmp}/instashit-panel-url.XXXXXX")
	if ! node tools/deploy-config.mjs --run-deploy "$CONFIG" "$WRANGLER" "$TMP_URL_FILE"; then
		die "Deploy failed. Check the Wrangler output above."
	fi
	URL=$(cat "$TMP_URL_FILE" 2>/dev/null || true)
	[ -n "$URL" ] && save_deploy_url "$NAME" "$URL"

	say ""
	say "------------------------------------------------------------"
	say "Deployed: $NAME"
	say "D1 DB:    $DB_NAME ($DB_ID)"
	if [ -n "$URL" ]; then
		say "URL:      $URL"
	else
		say "Open Cloudflare -> Workers & Pages -> $NAME to find the URL."
	fi
	say ""
	if [ "$COMMAND" = "setup" ] || [ -z "$SAVED_DB_ID" ]; then
		say "First run:"
		say "  1. Open the URL and create the administrator (12+ character password)."
		say "  2. Add an InstaBox account with a machines:write API key."
		say "  3. Enable keepalive on a machine, or connect a Telegram bot."
		say ""
	fi
	say "Saved target in $CONFIG (ignored by Git)."
	say "Next update: sh deploy-panel.sh update"
	say "------------------------------------------------------------"
}

git_pull_latest() {
	[ "$NO_PULL" = "1" ] && { say "Skipping git pull (--no-pull)."; return 0; }
	if [ ! -d .git ] || ! command -v git >/dev/null 2>&1; then
		warn "Git repository not detected; skipping git pull."
		return 0
	fi

	BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)
	BEFORE=$(git rev-parse --short HEAD 2>/dev/null || true)
	say "Git         ${BRANCH:-unknown} @ ${BEFORE:-unknown}"

	DIRTY=$(git status --porcelain --untracked-files=no 2>/dev/null || true)
	if [ -n "$DIRTY" ]; then
		warn "Tracked files have uncommitted local changes:"
		printf '%s\n' "$DIRTY" >&2
		if have_tty && [ "$AUTO_YES" != "1" ]; then
			if confirm "Continue update without running 'git pull'?" n; then
				return 0
			fi
			die "Aborted. Commit or stash your changes, or rerun with --no-pull."
		else
			die "Refusing to 'git pull' with uncommitted tracked changes. Commit/stash them or pass --no-pull."
		fi
	fi

	say "Pulling latest updates (git pull --ff-only)..."
	git pull --ff-only || die "git pull --ff-only failed. Resolve branch divergence, or rerun with --no-pull."
	AFTER=$(git rev-parse --short HEAD 2>/dev/null || true)
	if [ -n "$BEFORE" ] && [ -n "$AFTER" ] && [ "$BEFORE" != "$AFTER" ]; then
		say "Updated     $BEFORE -> $AFTER"
	else
		say "Repository  already up to date ($AFTER)"
	fi
}

cmd_setup() {
	say "InstaShit Panel · Setup & deploy"
	say ""
	ensure_tooling
	load_saved_config
	ensure_auth
	resolve_account 1
	resolve_target 1
	write_config_build_and_deploy
}

cmd_deploy() {
	say "InstaShit Panel · Cloudflare deploy"
	say ""
	ensure_tooling
	load_saved_config
	ensure_auth
	if [ -z "$SAVED_DB_ID" ] && [ -z "$CLI_DB_ID" ] && [ -z "$ENV_DB_ID" ] && [ -z "$CLI_DB_NAME" ] && [ -z "$ENV_DB_NAME" ] && have_tty && [ "$AUTO_YES" != "1" ]; then
		resolve_account 1
		resolve_target 1
	else
		resolve_account 0
		resolve_target 0
	fi
	write_config_build_and_deploy
}

cmd_update() {
	say "InstaShit Panel · Update & redeploy"
	say ""
	git_pull_latest
	ensure_tooling
	load_saved_config
	ensure_auth
	resolve_account 0
	resolve_target 0
	write_config_build_and_deploy
}

cmd_login() {
	say "InstaShit Panel · Cloudflare login"
	say ""
	ensure_tooling
	configure_auth_env
	run_oauth_login
	WHOAMI_OUT=$(run_wrangler whoami 2>&1) || die "Could not verify Cloudflare login."
	parse_whoami_output
	if [ -n "$WHOAMI_AUTH" ]; then
		say "Cloudflare  $WHOAMI_AUTH"
	else
		say "Cloudflare  logged in"
	fi
	if [ -n "$WHOAMI_ACCOUNTS" ]; then
		say "Accounts:"
		while IFS='	' read -r A_NAME A_ID; do
			[ -n "$A_ID" ] || continue
			say "  - $A_NAME ($A_ID)"
		done <<EOF
$WHOAMI_ACCOUNTS
EOF
	fi
}

cmd_status() {
	say "InstaShit Panel · Status"
	say ""
	if [ -d .git ] && command -v git >/dev/null 2>&1; then
		BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)
		COMMIT=$(git rev-parse --short HEAD 2>/dev/null || true)
		DIRTY_COUNT=$(git status --porcelain --untracked-files=no 2>/dev/null | grep -c . || true)
		say "Git         ${BRANCH:-unknown} @ ${COMMIT:-unknown} (${DIRTY_COUNT} modified tracked files)"
	fi
	ensure_tooling
	load_saved_config

	if [ "$TERMUX" = "1" ]; then
		if [ -f "${PREFIX:-/data/data/com.termux/files/usr}/libexec/wrangler-termux/preload.cjs" ]; then
			say "Termux shim active (preload.cjs)"
		elif termux_wrangler_healthy; then
			say "Termux shim legacy workerd patch (run 'sh deploy-panel.sh termux' to upgrade)"
		else
			say "Termux shim MISSING (run 'sh deploy-panel.sh termux')"
		fi
	fi

	configure_auth_env
	if [ "$TERMUX" = "1" ] && ! termux_token_active && [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
		say "Auth        OAuth (ambient CLOUDFLARE_API_TOKEN ignored)"
	fi

	WHOAMI_OUT=$(run_wrangler whoami 2>&1)
	WHOAMI_CODE=$?
	if [ "$WHOAMI_CODE" -eq 0 ] && ! printf '%s' "$WHOAMI_OUT" | grep -qi 'not authenticated\|You are not logged in'; then
		parse_whoami_output
		say "Cloudflare  ${WHOAMI_AUTH:-logged in}"
		if [ -n "$WHOAMI_ACCOUNTS" ]; then
			while IFS='	' read -r A_NAME A_ID; do
				[ -n "$A_ID" ] || continue
				say "Account     $A_NAME ($A_ID)"
			done <<EOF
$WHOAMI_ACCOUNTS
EOF
		fi
	else
		say "Cloudflare  not logged in (run 'sh deploy-panel.sh login')"
	fi

	say ""
	if [ -f "$CONFIG" ] && [ -n "$SAVED_NAME" ]; then
		say "Saved config ($CONFIG):"
		say "  Worker:   $SAVED_NAME"
		if [ -n "$SAVED_URL" ]; then
			say "  URL:      $SAVED_URL"
		else
			say "  URL:      (available after next deploy)"
		fi
		say "  D1 DB:    ${SAVED_DB_NAME:-unset} (${SAVED_DB_ID:-unset})"
		[ -n "$SAVED_ACCOUNT_ID" ] && say "  Account:  $SAVED_ACCOUNT_ID"
		if [ "$WHOAMI_CODE" -eq 0 ] && [ -n "$SAVED_DB_ID" ]; then
			[ -n "$SAVED_ACCOUNT_ID" ] && export CLOUDFLARE_ACCOUNT_ID="$SAVED_ACCOUNT_ID"
			fetch_d1_rows
			VERIFIED_NAME=$(d1_find_name_by_id "$SAVED_DB_ID")
			if [ -n "$VERIFIED_NAME" ]; then
				say "  D1 check: OK (exists in Cloudflare as '$VERIFIED_NAME')"
			elif [ -n "$D1_ROWS" ]; then
				say "  D1 check: NOT FOUND in this account (run 'sh deploy-panel.sh setup')"
			fi
		fi
	else
		say "Saved config: none yet (run 'sh deploy-panel.sh setup')"
	fi
}

cmd_termux() {
	[ "$TERMUX" = "1" ] || die "The 'termux' command is only for Termux/Android."
	say "InstaShit Panel · Termux Wrangler setup"
	say ""
	FORCE_REINSTALL=0
	if termux_wrangler_healthy && have_tty && [ "$AUTO_YES" != "1" ]; then
		say "Current: $(wrangler --version 2>/dev/null | sed '/^[[:space:]]*$/d; /^─/d' | head -n 1 | sed 's/^[[:space:]]*//')"
		if confirm "Force reinstall even if already on the latest verified version?" n; then
			FORCE_REINSTALL=1
		fi
	fi
	install_wrangler_termux "$FORCE_REINSTALL"
}

show_menu() {
	load_saved_config
	say "InstaShit Panel · Cloudflare Manager"
	say "Credits:  xnote12"
	say "------------------------------------------------------------"
	if [ "$TERMUX" = "1" ]; then
		say "Platform: Termux/Android"
	else
		say "Platform: $(uname -s 2>/dev/null || echo Desktop)"
	fi
	if [ -n "$SAVED_NAME" ] && [ -n "$SAVED_DB_ID" ]; then
		say "Target:   $SAVED_NAME  |  D1: ${SAVED_DB_NAME:-db} ($SAVED_DB_ID)"
		[ -n "$SAVED_URL" ] && say "URL:      $SAVED_URL"
	else
		say "Target:   not configured yet"
	fi
	say "------------------------------------------------------------"
	say "  1) Setup / reconfigure   (login, Worker name, D1 database & deploy)"
	say "  2) Deploy                (build & deploy using saved target)"
	say "  3) Update                (git pull, sync deps, build & deploy)"
	say "  4) Cloudflare login      (OAuth login / switch account)"
	say "  5) Status & diagnostics  (check environment, auth & D1)"
	if [ "$TERMUX" = "1" ]; then
		say "  6) Termux Wrangler setup (install, repair, or update wrangler-termux)"
	fi
	say "  0) Exit (or q / Ctrl+C)"
	say ""

	DEFAULT_MENU=1
	[ -n "$SAVED_DB_ID" ] && DEFAULT_MENU=2
	prompt_line "Choose an action" "$DEFAULT_MENU"
	say ""
	case "$REPLY" in
		1) COMMAND=setup; cmd_setup ;;
		2) COMMAND=deploy; cmd_deploy ;;
		3) COMMAND=update; cmd_update ;;
		4) COMMAND=login; cmd_login ;;
		5) COMMAND=status; cmd_status ;;
		6)
			if [ "$TERMUX" = "1" ]; then
				COMMAND=termux; cmd_termux
			else
				die "Invalid selection: $REPLY"
			fi
			;;
		0|q|Q|exit) exit 0 ;;
		*) die "Invalid selection: $REPLY" ;;
	esac
}

parse_args "$@"
ensure_repo_root

if [ -z "$COMMAND" ]; then
	if have_tty && [ "$AUTO_YES" != "1" ]; then
		show_menu
	else
		COMMAND=deploy
		cmd_deploy
	fi
else
	case "$COMMAND" in
		setup) cmd_setup ;;
		deploy) cmd_deploy ;;
		update) cmd_update ;;
		login) cmd_login ;;
		status) cmd_status ;;
		termux) cmd_termux ;;
	esac
fi
