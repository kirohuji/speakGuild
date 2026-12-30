#!/bin/bash
# Xcode Cloud post-clone: build the web app and sync it into the iOS project.
# Setup: docs/iOS-Xcode-Cloud构建.md
set -euo pipefail

NODE_VERSION="22.22.3"
PNPM_VERSION="10.7.0"
REQUIRED_ENV=(
  VITE_API_BASE_URL
  VITE_AUTH_BASE_URL
  VITE_APPLE_CLIENT_ID
  VITE_WECHAT_APP_ID
  VITE_WECHAT_UNIVERSAL_LINK
  VITE_REVENUECAT_API_KEY
)

fail() {
  echo "error: $*" >&2
  exit 1
}

# This script overwrites .env.production, so never run it on a dev machine.
[ "${CI_XCODE_CLOUD:-}" = "TRUE" ] || fail "This script only runs on Xcode Cloud."

REPO_ROOT="${CI_PRIMARY_REPOSITORY_PATH:?CI_PRIMARY_REPOSITORY_PATH is not set}"
FRONTEND_DIR="$REPO_ROOT/apps/frontend"
ENV_FILE="$FRONTEND_DIR/.env.production"

echo "==> Writing frontend env"
: > "$ENV_FILE"
if [ -n "${FRONTEND_ENV_BASE64:-}" ]; then
  decoded="$(printf '%s' "$FRONTEND_ENV_BASE64" | tr -d '[:space:]' | base64 -D)" || fail "FRONTEND_ENV_BASE64 is not valid base64."
  printf '%s\n' "$decoded" | tr -d '\r' | { grep -E '^VITE_[A-Z0-9_]+=' || true; } > "$ENV_FILE"
fi
# Individually defined VITE_ workflow variables also work; Vite prefers them.
for key in "${REQUIRED_ENV[@]}"; do
  [ -n "${!key:-}" ] || grep -Eq "^${key}=.+" "$ENV_FILE" \
    || fail "$key is missing. Set FRONTEND_ENV_BASE64 in the workflow Environment (pnpm -s --filter @manyu/frontend ios:cloud-env | pbcopy)."
done
echo "Loaded $(wc -l < "$ENV_FILE" | tr -d ' ') variables from FRONTEND_ENV_BASE64"
unset FRONTEND_ENV_BASE64 decoded CAP_LIVE_RELOAD_URL

echo "==> Installing Node $NODE_VERSION and pnpm $PNPM_VERSION"
TOOLS_DIR="$(mktemp -d)"
case "$(uname -m)" in
  arm64) NODE_ARCH="arm64" ;;
  *) NODE_ARCH="x64" ;;
esac
NODE_TARBALL="node-v${NODE_VERSION}-darwin-${NODE_ARCH}.tar.gz"
NODE_DIST="https://nodejs.org/dist/v${NODE_VERSION}"
curl -fsSL --retry 3 -o "$TOOLS_DIR/$NODE_TARBALL" "$NODE_DIST/$NODE_TARBALL"
curl -fsSL --retry 3 -o "$TOOLS_DIR/SHASUMS256.txt" "$NODE_DIST/SHASUMS256.txt"
(cd "$TOOLS_DIR" && grep " ${NODE_TARBALL}\$" SHASUMS256.txt | shasum -a 256 -c -)
tar -xzf "$TOOLS_DIR/$NODE_TARBALL" -C "$TOOLS_DIR"
rm "$TOOLS_DIR/$NODE_TARBALL"
export PATH="$TOOLS_DIR/node-v${NODE_VERSION}-darwin-${NODE_ARCH}/bin:$PATH"
npm install -g --no-fund --no-audit "pnpm@${PNPM_VERSION}"

export CI=true
export ELECTRON_SKIP_BINARY_DOWNLOAD=1

echo "==> Installing dependencies"
cd "$REPO_ROOT"
pnpm install --frozen-lockfile --filter "@manyu/frontend..."

echo "==> Building web app and syncing iOS"
cd "$FRONTEND_DIR"
pnpm run build

# Capacitor CLI only looks for App.xcodeproj and merely logs an error if it is
# missing. Provide the alias just for the sync so Xcode sees a single project.
PACKAGE_FILE="ios/App/CapApp-SPM/Package.swift"
: > "$PACKAGE_FILE"
ln -sfn ManYuDing.xcodeproj ios/App/App.xcodeproj
pnpm exec cap sync ios
rm ios/App/App.xcodeproj
[ -s "$PACKAGE_FILE" ] || fail "cap sync did not generate $PACKAGE_FILE."

test -f ios/App/App/public/index.html || fail "Web assets were not copied into the iOS project."
test -f ios/App/App/capacitor.config.json || fail "capacitor.config.json was not generated."

echo "==> Xcode Cloud preparation finished"
