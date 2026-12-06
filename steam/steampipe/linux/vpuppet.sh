#!/bin/sh
# What Steam launches on Linux (launch option: executable `vpuppet.sh`).
#
# The Linux depot ships the AppImage already extracted, in VPuppet/ next to
# this script (stage-linux.sh builds it), because:
#   - an AppImage mounts itself with FUSE, and many systems (and Steam's
#     containers) have no fusermount: "No suitable fusermount binary found";
#   - Steam starts native games inside its "scout" runtime, which puts its own
#     2012-era libraries first on LD_LIBRARY_PATH. LD_LIBRARY_PATH beats the
#     bundle's RUNPATH, so the bundled Pango ended up with scout's HarfBuzz:
#     "undefined symbol: hb_ot_metrics_get_position". VPuppet carries
#     everything scout would provide, so scout is taken off the path here.
here=$(dirname "$(readlink -f "$0")")
export APPDIR="$here/VPuppet"

clean=
IFS=:
for p in ${LD_LIBRARY_PATH-}; do
  case $p in
    '' | *steam-runtime* | */ubuntu12_32* | */ubuntu12_64*) ;;
    *) clean=${clean:+$clean:}$p ;;
  esac
done
unset IFS
if [ -n "$clean" ]; then export LD_LIBRARY_PATH="$clean"; else unset LD_LIBRARY_PATH; fi

exec "$APPDIR/AppRun" "$@"
