#!/bin/sh
# Two IPP printers that keep what they are sent: a colour one that takes PDF,
# and a plain one that takes only raster, like many cheap lasers.
set -eu
mkdir -p /run/dbus
rm -f /run/dbus/pid /run/avahi-daemon/pid
dbus-daemon --system
avahi-daemon -D --no-drop-root --no-chroot
sleep 1
ippeveprinter -p 631 -2 -k -d /printed/colour -s 10,10 \
  -f application/pdf,image/jpeg,image/pwg-raster \
  -M Practice -m "Colour printer" "Practice Colour" &
exec ippeveprinter -p 632 -2 -k -d /printed/mono \
  -f image/pwg-raster,image/urf \
  -M Practice -m "Mono printer" "Practice Mono"
