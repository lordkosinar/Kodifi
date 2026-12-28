#!/bin/sh
# Packs the add-on into the zip that Kodi installs.
set -e
cd "$(dirname "$0")"
version=$(sed -n 's/^<addon .* version="\([^"]*\)".*/\1/p' webinterface.kodifi/addon.xml)
mkdir -p dist
rm -f dist/*.zip
zip -qrX "dist/webinterface.kodifi-$version.zip" webinterface.kodifi -x '*/.*'
ls dist
