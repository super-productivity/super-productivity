#!/bin/bash
# Builds the trial app for Android with its own ID, name, icon and signing key, so that it sits
# beside the real app and never touches its data. Needs the Android SDK (ANDROID_HOME) and
# Java 21.
#   npm run field-sync:android
#
# The signing key: Android installs an update only if it has the same key as the app on the
# phone. Otherwise the app must be uninstalled first, and its data is gone. The first build
# makes the key in ~/.super-productivity-field-sync/android.keystore (FIELD_SYNC_KEYSTORE for
# another place). Keep a copy of that file and use it on every computer that builds. Whoever
# has it can make updates for the trial app, so it never belongs in the repository.
set -e
cd "$(dirname "$0")/../.."
KEY=${FIELD_SYNC_KEYSTORE:-$HOME/.super-productivity-field-sync/android.keystore}
export FIELD_SYNC_KEYSTORE=$KEY
if [ ! -f "$KEY" ]; then
  mkdir -p "$(dirname "$KEY")"
  (umask 077 && keytool -genkeypair -keystore "$KEY" -storetype PKCS12 -storepass fieldsync \
    -alias fieldsync -keyalg RSA -keysize 4096 -validity 36500 -dname "CN=field-sync-trial")
  echo "NEW signing key: $KEY"
  echo "Keep a copy. Without this file the app on the phone cannot be updated."
fi

# WEB=<folder> takes web files that are built already.
if [ -z "$WEB" ]; then
  node tools/field-sync/own-test/build.mjs web --at-root
  WEB=.tmp/own-test/web/browser
fi
# Capacitor copies what `webDir` names; the setting itself stays as it is.
rm -rf dist/browser
mkdir -p dist
cp -r "$WEB" dist/browser
npm run sync:android
(cd android && ./gradlew --init-script ../tools/field-sync/android.init.gradle assembleFdroidDebug "$@")
APK=$(ls android/app/build/outputs/apk/fdroid/debug/*.apk)
echo "Key:        $(keytool -list -keystore "$KEY" -storepass fieldsync 2>/dev/null | grep -o 'SHA-256.*')"
echo "Install it: adb install -r $APK"
