"""Adjust the generated Capacitor Android project for Ride & Rise.

Usage: python3 patch_android.py <version_code> <version_name>
Run from android-app/ after `npx cap add android`.
"""
import re
import sys
from pathlib import Path

code, name = sys.argv[1], sys.argv[2]

# 1. Location + foreground-service + notification permissions.
manifest = Path("android/app/src/main/AndroidManifest.xml")
m = manifest.read_text()
perms = """    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_LOCATION" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
    <uses-permission android:name="android.permission.WAKE_LOCK" />
"""
anchor = '<uses-permission android:name="android.permission.INTERNET" />'
assert anchor in m, "INTERNET permission anchor missing from manifest"
if "ACCESS_FINE_LOCATION" not in m:
    m = m.replace(anchor, anchor + "\n" + perms)
# Health Connect: keep only the health permissions Ride & Rise uses (the plugin declares many more).
used = {"READ_EXERCISE", "READ_HEART_RATE", "WRITE_DISTANCE", "WRITE_ACTIVE_CALORIES_BURNED"}
unused = ["STEPS", "DISTANCE", "ACTIVE_CALORIES_BURNED", "HEART_RATE", "WEIGHT", "SLEEP", "RESPIRATORY_RATE",
          "OXYGEN_SATURATION", "RESTING_HEART_RATE", "HEART_RATE_VARIABILITY", "VO2_MAX", "BLOOD_PRESSURE",
          "BLOOD_GLUCOSE", "BODY_TEMPERATURE", "HEIGHT", "FLOORS_CLIMBED", "BODY_FAT", "BASAL_BODY_TEMPERATURE",
          "BASAL_METABOLIC_RATE", "TOTAL_CALORIES_BURNED", "MINDFULNESS", "HYDRATION", "NUTRITION"]
removals = "".join(
    f'    <uses-permission android:name="android.permission.health.{rw}_{n}" tools:node="remove" />\n'
    for n in unused for rw in ("READ", "WRITE") if f"{rw}_{n}" not in used)
if 'xmlns:tools=' not in m:
    m = m.replace('<manifest xmlns:android="http://schemas.android.com/apk/res/android"',
                  '<manifest xmlns:android="http://schemas.android.com/apk/res/android"\n    xmlns:tools="http://schemas.android.com/tools"', 1)
assert 'xmlns:tools=' in m, "could not add tools namespace"
if 'tools:node="remove"' not in m:
    m = m.replace(anchor, anchor + "\n" + removals)
manifest.write_text(m)

# 2. Version numbers, permanent signing key, no code shrinking.
gradle = Path("android/app/build.gradle")
g = gradle.read_text()
g = re.sub(r"versionCode \d+", f"versionCode {code}", g)
g = re.sub(r'versionName "[^"]*"', f'versionName "{name}"', g)
signing = """
    signingConfigs {
        release {
            storeFile file('../../ride-and-rise.p12')
            storePassword 'rideandrise'
            keyAlias 'rideandrise'
            keyPassword 'rideandrise'
            storeType 'pkcs12'
        }
    }
    buildTypes {"""
if "signingConfigs" not in g:
    g = g.replace("\n    buildTypes {", signing, 1)
g = g.replace("minifyEnabled true", "minifyEnabled false\n            signingConfig signingConfigs.release", 1)
assert "signingConfig signingConfigs.release" in g, "could not add signing to release build"
gradle.write_text(g)
print(f"Patched Android project: version {name} ({code})")
