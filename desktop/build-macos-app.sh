#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_NAME="能量大乱斗舞台"
EXECUTABLE_NAME="TrendClashStage"
BUNDLE_ID="com.livestock.trendclash.stage"

SWIFT_SRC="${SCRIPT_DIR}/macos/TrendClashStage.swift"
ICON_GEN_SRC="${SCRIPT_DIR}/macos/GenerateIcon.swift"
APP_BUNDLE="${SCRIPT_DIR}/${APP_NAME}.app"
CONTENTS_DIR="${APP_BUNDLE}/Contents"
MACOS_DIR="${CONTENTS_DIR}/MacOS"
RESOURCES_DIR="${CONTENTS_DIR}/Resources"
INFO_PLIST="${CONTENTS_DIR}/Info.plist"
PKG_INFO="${CONTENTS_DIR}/PkgInfo"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: build-macos-app.sh requires macOS (Darwin)." >&2
  exit 1
fi

HOST_ARCH="$(uname -m)"
case "${HOST_ARCH}" in
  arm64|x86_64)
    TARGET_ARCH="${HOST_ARCH}"
    ;;
  *)
    TARGET_ARCH="arm64"
    ;;
esac
TARGET_TRIPLE="${TARGET_ARCH}-apple-macosx14.0"

echo "==> Building native macOS broadcast stage app (${TARGET_TRIPLE})..."
rm -rf "${APP_BUNDLE}"
mkdir -p "${MACOS_DIR}" "${RESOURCES_DIR}"

# 1. Compile Swift native stage executable (Cocoa + WebKit, Metal-composited)
swiftc \
  -O \
  -target "${TARGET_TRIPLE}" \
  -framework Cocoa \
  -framework WebKit \
  "${SWIFT_SRC}" \
  -o "${MACOS_DIR}/${EXECUTABLE_NAME}"

chmod +x "${MACOS_DIR}/${EXECUTABLE_NAME}"

# 2. Generate sleek red/gold 「斗」 AppIcon.icns with safe fallback
HAS_ICON=false
TMP_ICON_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_ICON_DIR}"' EXIT

if [[ -f "${ICON_GEN_SRC}" ]] && command -v iconutil >/dev/null 2>&1; then
  ICONSET_DIR="${TMP_ICON_DIR}/AppIcon.iconset"
  ICON_GEN_BIN="${TMP_ICON_DIR}/GenerateIcon"
  if swiftc -O -target "${TARGET_TRIPLE}" -framework Cocoa "${ICON_GEN_SRC}" -o "${ICON_GEN_BIN}" \
    && "${ICON_GEN_BIN}" "${ICONSET_DIR}" \
    && iconutil -c icns "${ICONSET_DIR}" -o "${RESOURCES_DIR}/AppIcon.icns"; then
    HAS_ICON=true
    echo "==> Generated AppIcon.icns"
  else
    echo "==> Warning: AppIcon.icns generation failed; continuing without custom icon." >&2
  fi
fi

# 3. Write Contents/Info.plist and Contents/PkgInfo
ICON_PLIST_ENTRY=""
if [[ "${HAS_ICON}" == "true" ]]; then
  ICON_PLIST_ENTRY=$'  <key>CFBundleIconFile</key>\n  <string>AppIcon</string>'
fi

cat > "${INFO_PLIST}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleDisplayName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundleExecutable</key>
  <string>${EXECUTABLE_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSSupportsAutomaticGraphicsSwitching</key>
  <true/>
${ICON_PLIST_ENTRY}
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
EOF

printf 'APPL????' > "${PKG_INFO}"

# 4. Validate Info.plist and ad-hoc sign the app bundle cleanly
plutil -lint "${INFO_PLIST}"
codesign --force --deep --sign - "${APP_BUNDLE}"
codesign --verify --deep --strict "${APP_BUNDLE}"

echo "==> Built & signed: ${APP_BUNDLE}"
file "${MACOS_DIR}/${EXECUTABLE_NAME}"
