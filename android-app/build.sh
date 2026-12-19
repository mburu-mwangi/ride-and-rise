#!/usr/bin/env bash
# Builds the signed Ride & Rise APK. Used by .github/workflows/android.yml.
# Needs Node 24+, JDK 21 and the Android SDK.
set -euo pipefail
cd "$(dirname "$0")"
VERSION_CODE="${1:-1}"
VERSION_NAME="${2:-1.0.$VERSION_CODE}"

rm -rf www android
mkdir www
cp ../index.html ../privacypolicy.html ../firebase-config.js ../manifest.webmanifest ../icon-192.png ../icon-512.png ../apple-touch-icon.png www/
cp -r ../vendor www/vendor
cp -r ../video www/video

npm ci
npx cap add android
cp -rf res/. android/app/src/main/res/
python3 patch_android.py "$VERSION_CODE" "$VERSION_NAME"
npx cap sync android

chmod +x android/gradlew
(cd android && ./gradlew assembleRelease --no-daemon --stacktrace)
cp android/app/build/outputs/apk/release/app-release.apk ride-and-rise.apk
echo "Built android-app/ride-and-rise.apk"
