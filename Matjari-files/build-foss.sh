#!/usr/bin/env bash
# ============================================================
#  build-foss.sh — متجري FOSS (النسخة الحرة)
#  ينتج: AppImage + deb + rpm + APK + web/ بدون قيود
#
#  الاستخدام:
#    ./build-foss.sh           # كل شيء
#    ./build-foss.sh web       # ويب فقط
#    ./build-foss.sh appimage  # AppImage فقط
#    ./build-foss.sh pkgs      # حزم deb + rpm فقط (rpm يحتاج rpmbuild)
#    ./build-foss.sh apk       # APK فقط
# ============================================================
set -u  # لا -e — نريد المتابعة عند فشل cp واحد

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'

VERSION=$(node -p "require('./package.json').version" 2>/dev/null || echo "2.9.10")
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
  # حذف القديم ⇒ لا يُنسخ AppImage إصدار سابق (حدث في 2.9.9 قبل الإصلاح)
  rm -f dist_electron/*.AppImage
  npx electron-builder --linux AppImage 2>&1 | tail -10
  IMG=$(ls dist_electron/Matjari-${VERSION}-x86_64.AppImage 2>/dev/null | head -1)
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

# ── [2ب] حزم deb + rpm ──
if [ "$TARGET" = "all" ] || [ "$TARGET" = "pkgs" ]; then
  echo -e "\n${BLUE}━━━ [2ب] بناء deb + rpm ━━━${NC}"
  rm -f dist_electron/*.deb dist_electron/*.rpm
  npx electron-builder --linux deb --x64 2>&1 | tail -4
  # rpm: fpm 1.9 المرفق مع electron-builder لا يتوافق مع rpmbuild ≥ 4.19 (ديبيان 13)
  #   ⇒ fpm أحدث من gem المستخدم إن وُجد:  gem install --user-install fpm
  if command -v rpmbuild >/dev/null; then
    for G in "$HOME"/.local/share/gem/ruby/*/bin "$HOME"/.gem/ruby/*/bin; do [ -x "$G/fpm" ] && export PATH="$G:$PATH"; done
    if command -v fpm >/dev/null; then
      USE_SYSTEM_FPM=true npx electron-builder --linux rpm --x64 2>&1 | tail -4
    else
      npx electron-builder --linux rpm --x64 2>&1 | tail -4
    fi
  else
    echo -e "${YELLOW}  ⚠ rpmbuild غير مثبّت — تخطّي rpm (sudo apt install rpm)${NC}"
  fi
  for PKG in dist_electron/*.deb dist_electron/*.rpm; do
    [ -f "$PKG" ] || continue
    DST="$OUT_DIR/$(basename "$PKG")"
    safe_copy "$PKG" "$DST" && echo -e "${GREEN}  ✓ $(basename "$PKG") جاهز${NC}"
  done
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
  # v2.9.10: نسخة release موقّعة بالمفتاح الدائم (~/.matjari-keys) — التحديث فوق النسخة المثبّتة يتطلّب نفس المفتاح
  if [ -f "$HOME/.matjari-keys/signing.properties" ]; then GRADLE_TASK=assembleRelease
  else GRADLE_TASK=assembleDebug; echo -e "${YELLOW}  ⚠ المفتاح الدائم غير موجود — APK بمفتاح debug (لا يصلح للتوزيع)${NC}"; fi
  (cd android && ./gradlew $GRADLE_TASK > /tmp/matjari-gradle.log 2>&1); GRADLE_RC=$?
  tail -5 /tmp/matjari-gradle.log
  [ $GRADLE_RC -ne 0 ] && echo -e "${RED}  ✗ فشل بناء APK (السجل: /tmp/matjari-gradle.log)${NC}"
  APK=$(find android/app/build/outputs/apk -name "*.apk" ! -name "*unsigned*" 2>/dev/null | head -1)
  if [ -n "$APK" ]; then
    DST="$OUT_DIR/matjari-${VERSION}-foss.apk"
    safe_copy "$APK" "$DST" && echo -e "${GREEN}  ✓ APK جاهز: $DST${NC}"
  else
    echo -e "${RED}  ✗ لم يُعثر على APK${NC}"
  fi
fi

# ── SHA-256 ──
echo -e "\n${BLUE}━━━ SHA-256 ━━━${NC}"
(cd "$OUT_DIR" && sha256sum *.AppImage *.deb *.rpm *.apk 2>/dev/null | tee SHA256SUMS.txt) || true

echo -e "\n${GREEN}✓ النسخة FOSS اكتملت في:${NC} $OUT_DIR\n"
echo -e "${BLUE}الملفات:${NC}"
ls -lh "$OUT_DIR" 2>/dev/null | tail -n +2
