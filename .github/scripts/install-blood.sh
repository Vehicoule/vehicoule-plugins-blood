#!/bin/sh
# Install Blood 0.0.22 (Linux x86_64) into $RUNNER_TEMP/blood and append it to
# $GITHUB_PATH when running on a GitHub Actions runner.
#
# Downloads the release archive and SHA256SUMS.txt from the GitHub release,
# verifies the archive checksum before extraction, and fails closed on any
# error. No secrets are required (public release artifacts only).
#
# Usage: sh .github/scripts/install-blood.sh

set -eu

BLOOD_VERSION="0.0.22"
BLOOD_ARCH="linux-x86_64"
BASE_URL="https://github.com/anomalyco/blood/releases/download/v${BLOOD_VERSION}"
ARCHIVE="blood-${BLOOD_VERSION}-${BLOOD_ARCH}.tar.gz"
CHECKSUMS="SHA256SUMS.txt"

# --- Determine install directory -------------------------------------------

if [ -n "${RUNNER_TEMP:-}" ]; then
    INSTALL_DIR="${RUNNER_TEMP}/blood"
else
    INSTALL_DIR="$(pwd)/.blood-install"
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

fail() {
    echo "error: $*" >&2
    exit 1
}

# --- Download ---------------------------------------------------------------

echo "Downloading ${ARCHIVE} from ${BASE_URL}/"
if command -v curl >/dev/null 2>&1; then
    curl -fsSL -o "${WORK_DIR}/${ARCHIVE}" "${BASE_URL}/${ARCHIVE}" \
        || fail "failed to download ${ARCHIVE}"
    curl -fsSL -o "${WORK_DIR}/${CHECKSUMS}" "${BASE_URL}/${CHECKSUMS}" \
        || fail "failed to download ${CHECKSUMS}"
elif command -v wget >/dev/null 2>&1; then
    wget -q -O "${WORK_DIR}/${ARCHIVE}" "${BASE_URL}/${ARCHIVE}" \
        || fail "failed to download ${ARCHIVE}"
    wget -q -O "${WORK_DIR}/${CHECKSUMS}" "${BASE_URL}/${CHECKSUMS}" \
        || fail "failed to download ${CHECKSUMS}"
else
    fail "neither curl nor wget is available"
fi

# --- Verify checksum --------------------------------------------------------

echo "Verifying SHA-256 checksum..."
EXPECTED=$(grep " ${ARCHIVE}\$" "${WORK_DIR}/${CHECKSUMS}" | awk '{print $1}')
[ -n "$EXPECTED" ] || fail "no checksum entry for ${ARCHIVE} in ${CHECKSUMS}"

if command -v sha256sum >/dev/null 2>&1; then
    ACTUAL=$(sha256sum "${WORK_DIR}/${ARCHIVE}" | awk '{print $1}')
elif command -v shasum >/dev/null 2>&1; then
    ACTUAL=$(shasum -a 256 "${WORK_DIR}/${ARCHIVE}" | awk '{print $1}')
else
    fail "neither sha256sum nor shasum is available"
fi

[ "$ACTUAL" = "$EXPECTED" ] \
    || fail "checksum mismatch: expected ${EXPECTED}, got ${ACTUAL}"

echo "Checksum OK: ${ACTUAL}"

# --- Extract ----------------------------------------------------------------

echo "Extracting to ${INSTALL_DIR}..."
mkdir -p "$INSTALL_DIR"
tar -xzf "${WORK_DIR}/${ARCHIVE}" -C "$INSTALL_DIR" \
    || fail "failed to extract ${ARCHIVE}"

# Locate the blood binary within the extracted archive.
BLOOD_BIN=$(find "$INSTALL_DIR" -type f -name "blood" | head -n 1)
[ -n "$BLOOD_BIN" ] || fail "no 'blood' binary found in extracted archive"
[ -x "$BLOOD_BIN" ] || chmod +x "$BLOOD_BIN"

BLOOD_BIN_DIR=$(dirname "$BLOOD_BIN")

# --- Verify installation ----------------------------------------------------

"$BLOOD_BIN" --version || fail "installed blood binary failed --version check"

# --- Append to GITHUB_PATH --------------------------------------------------

if [ -n "${GITHUB_PATH:-}" ]; then
    echo "$BLOOD_BIN_DIR" >> "$GITHUB_PATH"
    echo "Appended ${BLOOD_BIN_DIR} to GITHUB_PATH"
else
    echo "GITHUB_PATH not set; add ${BLOOD_BIN_DIR} to PATH manually:"
    echo "  export PATH=\"${BLOOD_BIN_DIR}:\$PATH\""
fi

echo "Blood ${BLOOD_VERSION} installed successfully."
