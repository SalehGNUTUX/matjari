#!/usr/bin/env bash
# ============================================================
#  build-foss.sh — متجري FOSS (النسخة الحرة)
#  ينتج: AppImage + APK + web/ بدون قيود
#
#  الاستخدام:
#    ./build-foss.sh           # كل شيء
#    ./build-foss.sh web       # ويب فقط
#    ./build-foss.sh appimage  # AppImage فقط
#    ./build-foss.sh apk       # APK فقط
# ============================================================
set -u  # لا -e — نريد المتابعة عند فشل cp واحد

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'

VERSION=$(node -p "require('./package.json').version" 2>/dev/null || echo "2.9.8")
TARGET="${1:-all}"

echo -e "\n${BLUE}════════════════════════════════════════${NC}"
echo -e "${BLUE}  متجري FOSS v${VERSION} — Build${NC}"
echo -e "${BLUE}════════════════════════════════════════${NC}\n"

export VITE_EDITION=foss

# مسار الإخراج: ../release/foss/{ver}/  (داخل مجلد Matjari/release/)
OUT_DIR="../release/foss/${VERSION}"
mkdir -p "$OUT_DIR" 2>/dev/null
if [ ! -d "$OUT_DIR" ]; then
  OUT_DIR="./release-foss-${VERSION}"
  mkdir -p "$OUT_DIR"
fi

# helper: نسخ آمن يتعامل مع "Text file busy" بالحذف والإعادة
safe_copy() {
  local src="$1" dst="$2"
  if [ -f "$dst" ]; then
    rm -f "$dst" 2>/dev/null || { echo -e "${YELLOW}  ⚠ الملف الوجهة قيد الاستخدام: $dst${NC}"; echo -e "${YELLOW}    أغلق التطبيق إن كان قيد التشغيل ثم أعد المحاولة.${NC}"; return 1; }
  fi
  cp "$src" "$dst" 2>/dev/null && return 0
  echo -e "${YELLOW}  ⚠ فشل النسخ: $dst${NC}"; return 1
}

# ── [1] الويب ──
if [ "$TARGET" = "all" ] || [ "$TARGET" = "web" ]; then
  echo -e "${BLUE}━━━ [1] بناء الويب ━━━${NC}"
  npm run build:foss || { echo -e "${RED}✗ فشل بناء الويب${NC}"; exit 1; }
  rm -rf "$OUT_DIR/web-foss" 2>/dev/null
  cp -r dist "$OUT_DIR/web-foss" 2>/dev/null && echo -e "${GREEN}  ✓ web-foss/ في $OUT_DIR${NC}" || echo -e "${YELLOW}  ⚠ فشل نسخ الويب${NC}"
fi

# ── [2] AppImage ──
if [ "$TARGET" = "all" ] || [ "$TARGET" = "appimage" ]; then
  echo -e "\n${BLUE}━━━ [2] بناء AppImage ━━━${NC}"
  npx electron-builder --linux AppImage 2>&1 | tail -10
  IMG=$(find dist_electron -name "*.AppImage" -not -path "*linux-unpacked*" 2>/dev/null | head -1)
  if [ -n "$IMG" ]; then
    DST="$OUT_DIR/Matjari-${VERSION}-foss-x86_64.AppImage"
    if safe_copy "$IMG" "$DST"; then
      chmod +x "$DST"
      echo -e "${GREEN}  ✓ AppImage جاهز: $DST${NC}"
    fi
  else
    echo -e "${RED}  ✗ لم يُعثر على AppImage في dist_electron/${NC}"
  fi
fi

# ── [3] APK ──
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
    DST="$OUT_DIR/matjari-${VERSION}-foss.apk"
    safe_copy "$APK" "$DST" && echo -e "${GREEN}  ✓ APK جاهز: $DST${NC}"
  else
    echo -e "${RED}  ✗ لم يُعثر على APK${NC}"
  fi
fi

# ── SHA-256 ──
echo -e "\n${BLUE}━━━ SHA-256 ━━━${NC}"
(cd "$OUT_DIR" && sha256sum *.AppImage *.apk 2>/dev/null | tee SHA256SUMS.txt) || true

echo -e "\n${GREEN}✓ النسخة FOSS اكتملت في:${NC} $OUT_DIR\n"
echo -e "${BLUE}الملفات:${NC}"
ls -lh "$OUT_DIR" 2>/dev/null | tail -n +2
