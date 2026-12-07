#!/usr/bin/env bash
# ============================================================
#  build-commercial.sh — متجري Commercial (التجريبية → كاملة بمفتاح)
#  ينتج: AppImage + APK + web/ مع نظام Trial + License
#  المخرجات تنتقل إلى Matjari-CV/trial/{ver}/
# ============================================================
set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; BLUE='\033[0;34m'; NC='\033[0m'

VERSION=$(node -p "require('./package.json').version" 2>/dev/null || echo "2.9.10")
TARGET="${1:-all}"

echo -e "\n${BLUE}════════════════════════════════════════════${NC}"
echo -e "${BLUE}  متجري Commercial v${VERSION} — Build${NC}"
echo -e "${BLUE}════════════════════════════════════════════${NC}\n"

export VITE_EDITION=commercial
export VITE_TRIAL_DAYS=14
export VITE_TRIAL_INVOICE_LIMIT=50

SECRET_FILE="../../Matjari-CV/license-tool/secret.key"
if [ -f "$SECRET_FILE" ]; then
  export VITE_LICENSE_SECRET=$(cat "$SECRET_FILE")
  echo -e "${GREEN}  ✓ تم تحميل SECRET${NC}"
else
  echo -e "${RED}  ⚠ secret.key غير موجود — سيُستخدم default للاختبار${NC}"
fi

OUT_DIR="../../Matjari-CV/trial/${VERSION}"
mkdir -p "$OUT_DIR"

echo -e "${BLUE}━━━ [1] بناء الويب ━━━${NC}"
npm run build:commercial

if [ "$TARGET" = "all" ] || [ "$TARGET" = "web" ]; then
  cp -r dist "$OUT_DIR/web-trial" 2>/dev/null || true
  echo -e "${GREEN}  ✓ web-trial/${NC}"
fi

if [ "$TARGET" = "all" ] || [ "$TARGET" = "appimage" ]; then
  echo -e "\n${BLUE}━━━ [2] بناء AppImage ━━━${NC}"
  npx electron-builder --linux AppImage 2>&1 | tail -10
  IMG=$(find dist_electron -name "*.AppImage" 2>/dev/null | head -1)
  if [ -n "$IMG" ]; then
    cp "$IMG" "$OUT_DIR/Matjari-${VERSION}-trial-x86_64.AppImage"
    echo -e "${GREEN}  ✓ AppImage trial${NC}"
  fi
fi

if [ "$TARGET" = "all" ] || [ "$TARGET" = "apk" ]; then
  echo -e "\n${BLUE}━━━ [3] بناء APK ━━━${NC}"
  npx cap sync android 2>&1 | tail -5
  node scripts/patch-android-manifest.js > /dev/null || true
  # SDK أندرويد: من البيئة أو المكان الافتراضي
  export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
  [ -f android/local.properties ] || echo "sdk.dir=$ANDROID_HOME" > android/local.properties
  # حذف المخرجات القديمة ⇒ لا يُنسخ APK قديم إن فشل البناء
  rm -rf android/app/build/outputs/apk
  (cd android && ./gradlew assembleDebug > /tmp/matjari-gradle.log 2>&1); GRADLE_RC=$?
  tail -5 /tmp/matjari-gradle.log
  [ $GRADLE_RC -ne 0 ] && echo -e "${RED}  ✗ فشل بناء APK (السجل: /tmp/matjari-gradle.log)${NC}"
  APK=$(find android/app/build/outputs/apk -name "*.apk" 2>/dev/null | head -1)
  if [ -n "$APK" ]; then
    cp "$APK" "$OUT_DIR/matjari-${VERSION}-trial.apk"
    echo -e "${GREEN}  ✓ APK trial${NC}"
  fi
fi

echo -e "\n${BLUE}━━━ SHA-256 ━━━${NC}"
(cd "$OUT_DIR" && sha256sum * 2>/dev/null | tee SHA256SUMS.txt)

echo -e "\n${GREEN}✓ Commercial Trial اكتملت في:${NC} $OUT_DIR\n"
