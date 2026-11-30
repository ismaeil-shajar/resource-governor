#!/bin/bash
# Builds dist/deskbridge_<version>_all.deb (Debian / Ubuntu). Needs dpkg-deb. Other distros: use install.sh.
set -euo pipefail
cd "$(dirname "$0")"
VER=$(sed -n 's/^Version: //p' packaging/debian/control)
rm -rf build dist && mkdir -p dist
P=build/pkg
mkdir -p $P/DEBIAN $P/usr/bin $P/usr/lib/systemd/user $P/usr/share/doc/deskbridge
install -m644 packaging/debian/control $P/DEBIAN/control
install -m755 packaging/debian/postinst packaging/debian/prerm $P/DEBIAN/
install -m755 src/deskbridge.py $P/usr/bin/deskbridge
install -m644 packaging/systemd/deskbridge.service $P/usr/lib/systemd/user/
install -m644 README.md $P/usr/share/doc/deskbridge/
dpkg-deb --root-owner-group --build $P "dist/deskbridge_${VER}_all.deb"
ls -l dist
