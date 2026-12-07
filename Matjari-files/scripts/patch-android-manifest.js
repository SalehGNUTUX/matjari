#!/usr/bin/env node
/**
 * patch-android-manifest.js
 * شغّله بعد "npx cap add android" مباشرةً لإضافة الصلاحيات
 * الاستخدام: node scripts/patch-android-manifest.js
 */
const fs   = require('fs');
const path = require('path');

const MANIFEST = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'AndroidManifest.xml');

if (!fs.existsSync(MANIFEST)) {
  console.error('❌ AndroidManifest.xml غير موجود — شغّل أولاً: npx cap add android');
  process.exit(1);
}

let xml = fs.readFileSync(MANIFEST, 'utf-8');

// الصلاحيات المطلوبة
const PERMISSIONS = [
  '    <uses-permission android:name="android.permission.INTERNET" />',
  '    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />',
  '    <uses-permission android:name="android.permission.CAMERA" />',
  '    <uses-feature android:name="android.hardware.camera" android:required="false" />',
  '    <uses-feature android:name="android.hardware.camera.autofocus" android:required="false" />',
  '    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />',
  '    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="29" />',
  '    <uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />',
  '    <uses-permission android:name="android.permission.VIBRATE" />',
  // v2.9.9: أندرويد كمركز مزامنة + البلوتوث
  '    <uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />',
  '    <uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE" />',
  '    <uses-permission android:name="android.permission.WAKE_LOCK" />',
  '    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />',
  '    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_CONNECTED_DEVICE" />',
  '    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
  '    <uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />',
  '    <uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" />',
  '    <uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />',
  '    <uses-feature android:name="android.hardware.bluetooth" android:required="false" />',
  // v2.9.10: التحديث من داخل التطبيق (فتح مثبّت النظام على الـAPK المنزَّل)
  '    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />',
];

// أضف الصلاحيات غير الموجودة فقط (لا تكرار)
let added = 0;
for (const perm of PERMISSIONS) {
  const name = perm.match(/android:name="([^"]+)"/)?.[1];
  if (name && !xml.includes(name)) {
    xml = xml.replace('</manifest>', `${perm}\n</manifest>`);
    added++;
    console.log(`  ✅ أُضيف: ${name}`);
  } else {
    console.log(`  ⏭️  موجود: ${name}`);
  }
}

// أضف requestLegacyExternalStorage للـ application tag
if (!xml.includes('requestLegacyExternalStorage')) {
  xml = xml.replace(
    '<application',
    '<application\n        android:requestLegacyExternalStorage="true"'
  );
  console.log('  ✅ أُضيف: requestLegacyExternalStorage');
}

// v2.9.8: السماح بالاتصال بخادم المزامنة على الشبكة المحلية (ws://IP — المحتوى مشفّر طرفياً)
if (!xml.includes('usesCleartextTraffic')) {
  xml = xml.replace('<application', '<application\n        android:usesCleartextTraffic="true"');
  console.log('  ✅ أُضيف: usesCleartextTraffic (مزامنة الشبكة المحلية)');
}

fs.writeFileSync(MANIFEST, xml, 'utf-8');
console.log(`\n🎉 تم تحديث AndroidManifest.xml — أُضيف ${added} صلاحية جديدة`);
console.log('الخطوة التالية: npx cap sync android && cd android && ./gradlew assembleDebug');

// ── v2.9.9: خدمة المركز الأمامية + نسخ الكود الأصلي (android-native/) ──
{
  let x = fs.readFileSync(MANIFEST, 'utf-8');
  if (!x.includes('.hub.HubService')) {
    x = x.replace('</application>', `    <service android:name=".hub.HubService" android:exported="false" android:foregroundServiceType="connectedDevice" />\n    </application>`);
    fs.writeFileSync(MANIFEST, x, 'utf-8');
    console.log('  ✅ أُضيف: HubService (مركز المزامنة)');
  }
  const SRC = path.join(__dirname, '..', 'android-native');
  const JAVA = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'java');
  const copyDir = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const f of fs.readdirSync(from)) {
      const a = path.join(from, f), b = path.join(to, f);
      if (fs.statSync(a).isDirectory()) copyDir(a, b); else fs.copyFileSync(a, b);
    }
  };
  copyDir(path.join(SRC, 'java'), JAVA);
  fs.copyFileSync(path.join(SRC, 'MainActivity.java'), path.join(JAVA, 'com', 'matjari', 'pos', 'MainActivity.java'));
  console.log('  ✅ نُسخ الكود الأصلي: MatjariHub (مركز، بلوتوث، اتصالات)');
}

// ── إضافة intent-filter لفتح ملفات JSON (النسخ الاحتياطية) ──
let xml2 = fs.readFileSync(MANIFEST, 'utf-8');
const JSON_INTENT = `
        <intent-filter>
            <action android:name="android.intent.action.VIEW" />
            <category android:name="android.intent.category.DEFAULT" />
            <category android:name="android.intent.category.BROWSABLE" />
            <data android:mimeType="application/json" />
            <data android:mimeType="text/plain" />
            <data android:scheme="file" />
            <data android:scheme="content" />
        </intent-filter>`;

if (!xml2.includes('application/json')) {
  // أضف intent-filter داخل أول <activity> بعد الـ intent-filter الموجود
  xml2 = xml2.replace(
    /<\/intent-filter>(\s*<\/activity>)/,
    `</intent-filter>${JSON_INTENT}$1`
  );
  fs.writeFileSync(MANIFEST, xml2, 'utf-8');
  console.log('  ✅ أُضيف: intent-filter لملفات JSON (النسخ الاحتياطية)');
} else {
  console.log('  ⏭️  موجود: intent-filter للـ JSON');
}

// ── v2.9.10: رقم الإصدار + التوقيع بالمفتاح الدائم ──
// versionCode = 2.9.10 ⇒ 20910 (يجب أن يزيد مع كل إصدار وإلا يرفض أندرويد التحديث).
// المفتاح خارج المستودع: ~/.matjari-keys/signing.properties (لا يُرفع أبداً). بدونه
// يقع البناء إلى مفتاح debug لهذا الحاسوب، والناتج لا يصلح للتوزيع.
{
  const GRADLE = path.join(__dirname, '..', 'android', 'app', 'build.gradle');
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf-8'));
  const [ma, mi, pa] = String(pkg.version).split(/[.-]/).map(n => parseInt(n, 10) || 0);
  const code = ma * 10000 + mi * 100 + pa;
  let g = fs.readFileSync(GRADLE, 'utf-8');
  g = g.replace(/versionCode \d+/, `versionCode ${code}`).replace(/versionName "[^"]*"/, `versionName "${pkg.version}"`);
  if (!g.includes('matjariSigning')) {
    g = g.replace('    buildTypes {', `    def matjariSigning = new File(System.getProperty("user.home"), ".matjari-keys/signing.properties")
    if (matjariSigning.exists()) {
        def p = new Properties(); matjariSigning.withInputStream { p.load(it) }
        signingConfigs {
            permanent {
                storeFile file(p.getProperty("storeFile"))
                storePassword p.getProperty("storePassword")
                keyAlias p.getProperty("keyAlias")
                keyPassword p.getProperty("keyPassword")
            }
        }
    } else {
        logger.warn("تنبيه: المفتاح الدائم غير موجود (~/.matjari-keys) — التوقيع بمفتاح debug لا يصلح للتوزيع")
    }
    buildTypes {`);
    g = g.replace(/release \{\n(\s*)minifyEnabled false/, (m, sp) => `release {\n${sp}if (matjariSigning.exists()) signingConfig signingConfigs.permanent\n${sp}minifyEnabled false`);
  }
  fs.writeFileSync(GRADLE, g, 'utf-8');
  console.log(`  ✅ الإصدار ${pkg.version} (versionCode ${code}) والتوقيع الدائم`);
}
