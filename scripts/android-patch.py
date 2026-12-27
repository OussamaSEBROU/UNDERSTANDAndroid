#!/usr/bin/env python3
"""Patches the generated Capacitor Android project: version numbers and release signing."""
import os, pathlib, re

root = pathlib.Path("android/app")
gradle = root / "build.gradle"
text = gradle.read_text()

version_code = int(os.environ["VERSION_CODE"])
version_name = os.environ["VERSION_NAME"]

text = re.sub(r"versionCode\s*=?\s*\d+", f"versionCode {version_code}", text)
text = re.sub(r'versionName\s*=?\s*"[^"]*"', f'versionName "{version_name}"', text)

if "signingConfigs" not in text:
    text += """

android {
    signingConfigs {
        release {
            storeFile file(System.getenv("KS_FILE"))
            storePassword System.getenv("KS_PASS")
            keyAlias System.getenv("KS_ALIAS")
            keyPassword System.getenv("KS_PASS")
        }
    }
    buildTypes {
        release {
            signingConfig signingConfigs.release
        }
    }
    lint {
        checkReleaseBuilds false
        abortOnError false
    }
}
"""
gradle.write_text(text)

manifest = root / "src/main/AndroidManifest.xml"
m = manifest.read_text()
if "android:usesCleartextTraffic" not in m:
    m = m.replace("<application", '<application\n        android:usesCleartextTraffic="false"', 1)
# keeps a running translation alive when the user leaves the app
ns = "io.capawesome.capacitorjs.plugins.foregroundservice"
if ns not in m:
    perms = "".join(f'    <uses-permission android:name="android.permission.{p}" />\n' for p in ("FOREGROUND_SERVICE", "FOREGROUND_SERVICE_DATA_SYNC"))
    m = m.replace("</manifest>", perms + "</manifest>")
    m = m.replace("</application>", f'    <service android:name="{ns}.AndroidForegroundService" android:foregroundServiceType="dataSync" />\n    </application>')
manifest.write_text(m)

icon = root / "src/main/res/drawable/ic_stat_understand.xml"
icon.parent.mkdir(parents=True, exist_ok=True)
icon.write_text('<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24"><path android:fillColor="#FFFFFF" android:pathData="M4,4h16v13H9l-5,4z"/></vector>')
print("patched", version_code, version_name)

# "Share" from YouTube opens the app: the shared text becomes an understand:// link
m = manifest.read_text()
if "android.intent.action.SEND" not in m:
    share = '<intent-filter><action android:name="android.intent.action.SEND" /><category android:name="android.intent.category.DEFAULT" /><data android:mimeType="text/plain" /></intent-filter>'
    manifest.write_text(m.replace("</activity>", share + "</activity>", 1))

activity = root / "src/main/java/com/understand/subtitles/MainActivity.java"
activity.write_text("""package com.understand.subtitles;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static Intent asLink(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return intent;
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        if (text == null) return intent;
        return new Intent(intent).setAction(Intent.ACTION_VIEW).setData(Uri.parse("understand://share?text=" + Uri.encode(text)));
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        setIntent(asLink(getIntent()));
        super.onCreate(savedInstanceState);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(asLink(intent));
    }
}
""")
