#!/bin/sh
# Cargo runs programs through this on macOS.
#
# The keychain shows a password only to the app that stored it, and tells unsigned builds
# apart by their content. With a certificate every build of the app counts as the same one.
program=$1

if [ "$(basename "$program")" = app ]; then
    identity=$(security find-identity -v -p codesigning | awk '/"Apple Development/ { print $2; exit }')
    if [ -z "$identity" ]; then
        echo "No Apple Development certificate: after a rebuild macOS will not show saved passwords to the app." >&2
    else
        codesign --force --timestamp=none --identifier com.sucklessdb.dev --sign "$identity" "$program" ||
            echo "The app could not be signed: after a rebuild macOS will not show it saved passwords." >&2
    fi
fi

exec "$@"
