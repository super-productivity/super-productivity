#!/bin/bash
# Builds the trial app for Android as a debug APK with its own app ID, so that it sits beside
# the real app and never touches its data. Needs the Android SDK (ANDROID_HOME) and Java 21.
#   npm run field-sync:android
# The phone reaches the server on this computer over USB: adb reverse tcp:1901 tcp:1901
# Then the server's address is http://localhost:1901 on the phone too.
set -e
cd "$(dirname "$0")/../.."
npm run env
npx ng build --configuration development,fieldSync --output-path .tmp/field-sync-android
# Capacitor copies what `webDir` names; the setting itself stays as it is.
rm -rf dist/browser
mkdir -p dist
cp -r .tmp/field-sync-android/browser dist/browser
npm run sync:android
(cd android && ./gradlew --init-script ../tools/field-sync/android.init.gradle assembleFdroidDebug)
echo "Install it: adb install -r $(ls android/app/build/outputs/apk/fdroid/debug/*.apk)"
