#!/bin/sh
# Stage the Linux depot from a built AppImage (run on Linux; CI does it):
#
#   steam/steampipe/stage-linux.sh full src-tauri/target/release/bundle/appimage/VPuppet_*_amd64.AppImage
#   steam/steampipe/stage-linux.sh demo src-tauri/target-demo/release/bundle/appimage/VPuppet_*_amd64.AppImage
#
# Result, in steam/steampipe/staging/<edition>/linux/:
#   vpuppet.sh   the Steam launch option's executable (see linux/vpuppet.sh)
#   VPuppet/     the extracted AppImage (no FUSE needed to run it)
# The demo also gets libsteam_api.so in VPuppet/usr/lib, where the binary's
# RUNPATH ($ORIGIN/../lib) finds it.
set -eu
edition=${1:?full or demo}
image=${2:?path to the AppImage}
case $edition in full | demo) ;; *) echo "edition must be full or demo" >&2; exit 2 ;; esac

root=$(cd "$(dirname "$0")/../.." && pwd)
image=$(readlink -f "$image")
out="$root/steam/steampipe/staging/$edition/linux"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

chmod +x "$image"
(cd "$work" && "$image" --appimage-extract >/dev/null)
rm -rf "$out"
mkdir -p "$out"
mv "$work/squashfs-root" "$out/VPuppet"
cp "$root/steam/steampipe/linux/vpuppet.sh" "$out/vpuppet.sh"
chmod 755 "$out/vpuppet.sh"

if [ "$edition" = demo ]; then
  cp "$root/src-tauri/vendor/steam/libsteam_api.so" "$out/VPuppet/usr/lib/"
fi

test -x "$out/VPuppet/AppRun"
test -x "$out/VPuppet/usr/bin/vpuppet"
echo "staged $(du -sh "$out" | cut -f1) in $out"
