#!/bin/sh
# Stage one depot from a finished build, for the CI deploy
# (.github/workflows/steam-deploy.yml) or by hand:
#
#   steam/steampipe/stage.sh full|demo windows|macos|linux
#
# Output: steam/steampipe/staging/<edition>/<os>/, holding exactly the depot's
# files (ci/app_build_<edition>.vdf maps these folders). Expects the build in
# src-tauri/target (full) or src-tauri/target-demo (demo); macOS must be the
# signed, notarized universal build.
set -eu
edition=${1:?full or demo}
os=${2:?windows, macos or linux}
root=$(cd "$(dirname "$0")/../.." && pwd)
case $edition in full) target=target ;; demo) target=target-demo ;; *) echo "edition: full or demo" >&2; exit 2 ;; esac
t="$root/src-tauri/$target"
out="$root/steam/steampipe/staging/$edition/$os"

case $os in
  windows)
    rm -rf "$out"; mkdir -p "$out"
    cp "$t/release/vpuppet.exe" "$t/release/softcam.dll" "$t/release/LICENSE-softcam.txt" "$out/"
    [ "$edition" = demo ] && cp "$root/src-tauri/vendor/steam/steam_api64.dll" "$out/"
    ;;
  macos)
    app="$t/universal-apple-darwin/release/bundle/macos/VPuppet.app"
    codesign --verify --deep --strict "$app"
    xcrun stapler validate "$app"
    lipo -info "$app/Contents/MacOS/vpuppet" | grep -q 'x86_64 arm64'
    [ "$edition" = demo ] && test -f "$app/Contents/MacOS/libsteam_api.dylib"
    rm -rf "$out"; mkdir -p "$out"
    ditto "$app" "$out/VPuppet.app"
    ;;
  linux)
    sh "$root/steam/steampipe/stage-linux.sh" "$edition" "$t"/release/bundle/appimage/*.AppImage
    ;;
  *) echo "os: windows, macos or linux" >&2; exit 2 ;;
esac
find "$out" -name steam_appid.txt -delete
echo "staged $edition/$os: $(find "$out" -type f | wc -l | tr -d ' ') files"
