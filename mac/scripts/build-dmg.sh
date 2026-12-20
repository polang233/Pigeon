#!/usr/bin/env bash
# 构建分发磁盘映像：build/Pigeon-<version>.dmg。
# 打开 dmg 看到的是常见的安装窗口：左边 Pigeon、右边“应用程序”、中间一个箭头，背景上一两行中英双语的提示，
# 右下角一份“打不开时看这里 Read Me First.rtf”（源文件 mac/Resources/dmg-readme.html，打包时用 textutil 转成 RTF）。
# 背景图由 mac/scripts/dmg-background.swift 画；窗口怎么摆在 mac/scripts/dmg-layout.applescript 里，
# 打包时挂一个可写镜像、请访达摆好（屏幕上会闪一下访达窗口；第一次会问要不要允许控制“访达”），再转成只读压缩的。
# 访达摆不了（没给权限、没有图形界面、超时）时退回不带背景的普通窗口，打包照样成功，结尾会说。
# PIGEON_DMG_PLAIN=1 直接要不带背景的。
# 用法：mac/scripts/build-dmg.sh [--skip-build]
#
# 公证（要 Apple Developer 账号；这条路还没在有证书的机器上跑过）：
#   PIGEON_SIGN_IDENTITY="Developer ID Application: 名字 (TEAMID)"   给应用和 dmg 签名
#   PIGEON_NOTARY_PROFILE=<名字>   先用 xcrun notarytool store-credentials <名字> 存好凭据
# 两个都设了：签名应用 → 把应用打成 zip 交公证、等结果、staple 到应用 → 做 dmg → 签名 dmg → 交公证、staple 到 dmg。
# 只设了签名身份：签名但不公证（别人打开照样会被拦）。都没设：ad-hoc，结尾会说别人要怎么打开。
# PIGEON_BUILD_DIR 改产物目录，和 build-app.sh 一样。
set -euo pipefail

MAC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT_DIR="$(cd "$MAC_DIR/.." && pwd)"
BUILD_DIR="${PIGEON_BUILD_DIR:-$ROOT_DIR/build}"
APP="$BUILD_DIR/Pigeon.app"
SIGN_ID="${PIGEON_SIGN_IDENTITY:-}"
NOTARY="${PIGEON_NOTARY_PROFILE:-}"
SKIP_BUILD=0

for arg in "$@"; do
  case "$arg" in
    --skip-build) SKIP_BUILD=1 ;;
    -h|--help)
      echo "用法: mac/scripts/build-dmg.sh [--skip-build]"
      exit 0
      ;;
    *)
      echo "未知参数: $arg" >&2
      exit 64
      ;;
  esac
done

if [ "$SKIP_BUILD" -eq 0 ] || [ ! -d "$APP" ]; then
  bash "$MAC_DIR/scripts/build-app.sh"
fi

PLIST="$APP/Contents/Info.plist"
if [ ! -f "$PLIST" ]; then
  echo "没找到 $PLIST" >&2
  exit 1
fi

VERSION="$(/usr/libexec/PlistBuddy -c 'Print :PigeonVersion' "$PLIST" 2>/dev/null || /usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$PLIST")"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$ ]] || { echo '版本号无效' >&2; exit 1; }
DMG="$BUILD_DIR/Pigeon-$VERSION.dmg"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/pigeon-dmg.XXXXXX")"
STAGE="$WORK/stage"
mkdir -p "$STAGE"
MOUNTED=""
cleanup() {
  if [ -n "$MOUNTED" ]; then hdiutil detach "$MOUNTED" -quiet -force >/dev/null 2>&1 || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT

NOTARIZED=0
if [ -n "$SIGN_ID" ] && [ -n "$NOTARY" ]; then
  # 应用先单独公证、staple：拷进“应用程序”后不联网也能通过检查
  ZIP="$WORK/Pigeon-notarize.zip"
  ditto -c -k --keepParent "$APP" "$ZIP"
  xcrun notarytool submit "$ZIP" --keychain-profile "$NOTARY" --wait
  xcrun stapler staple "$APP"
  rm -f "$ZIP"
fi

README_NAME="打不开时看这里 Read Me First.rtf"
ditto "$APP" "$STAGE/Pigeon.app"
ln -s /Applications "$STAGE/Applications"
textutil -convert rtf -output "$STAGE/$README_NAME" "$MAC_DIR/Resources/dmg-readme.html"

rm -f "$DMG"
LAYOUT="没摆"
if [ "${PIGEON_DMG_PLAIN:-0}" != "1" ]; then
  # 背景图：1x 和 2x 合成一张 tiff，视网膜屏上也清楚
  mkdir -p "$STAGE/.background" "$WORK/bg"
  if swift "$MAC_DIR/scripts/dmg-background.swift" "$WORK/bg" >/dev/null 2>&1 \
     && tiffutil -cathidpicheck "$WORK/bg/background.png" "$WORK/bg/background@2x.png" -out "$STAGE/.background/background.tiff" >/dev/null 2>&1; then
    RW="$WORK/rw.dmg"
    SIZE_MB=$(( $(du -sm "$STAGE" | cut -f1) + 20 ))
    if hdiutil create -volname "Pigeon" -srcfolder "$STAGE" -fs HFS+ -format UDRW -size "${SIZE_MB}m" -ov "$RW" >/dev/null 2>&1; then
      MOUNTED="$(hdiutil attach -readwrite -noverify -noautoopen "$RW" 2>/dev/null | awk -F'\t' '/\/Volumes\//{print $NF}' | tail -1 || true)"
    fi
    if [ -n "$MOUNTED" ] && [ -d "$MOUNTED" ]; then
      VOL="$(basename "$MOUNTED")"
      # 新版访达在卷里会显示点开头的文件夹，给背景图目录打上隐藏标记
      chflags hidden "$MOUNTED/.background" 2>/dev/null || true
      command -v SetFile >/dev/null 2>&1 && SetFile -a V "$MOUNTED/.background" 2>/dev/null || true
      # 最多等 90 秒（第一次要你在弹框里允许控制“访达”）
      OUT="$WORK/layout.txt"
      osascript "$MAC_DIR/scripts/dmg-layout.applescript" "$VOL" "$README_NAME" >"$OUT" 2>&1 &
      OSA=$!
      for _ in $(seq 1 90); do kill -0 "$OSA" 2>/dev/null || break; sleep 1; done
      if kill -0 "$OSA" 2>/dev/null; then kill "$OSA" 2>/dev/null; echo "等访达超时" >>"$OUT"; fi
      if wait "$OSA" 2>/dev/null && grep -q "位置 Pigeon.app 170,200" "$OUT" && grep -q "位置 Applications 470,200" "$OUT" \
         && [ -f "$MOUNTED/.DS_Store" ]; then
        LAYOUT="摆好了"
        sed 's/^/  /' "$OUT"
      else
        LAYOUT="访达没摆成：$(tr '\n' ' ' <"$OUT" | cut -c1-200)"
      fi
      rm -rf "$MOUNTED/.fseventsd" "$MOUNTED/.Trashes" 2>/dev/null || true
      chmod -Rf go-w "$MOUNTED" 2>/dev/null || true
      sync
      hdiutil detach "$MOUNTED" -quiet || hdiutil detach "$MOUNTED" -quiet -force
      MOUNTED=""
      if [ "$LAYOUT" = "摆好了" ]; then
        hdiutil convert "$RW" -format UDZO -imagekey zlib-level=9 -o "$DMG" >/dev/null
      fi
    else
      LAYOUT="可写镜像挂不上"
    fi
  else
    LAYOUT="背景图没画出来"
  fi
fi
if [ ! -f "$DMG" ]; then
  # 退回：不带背景的普通窗口
  rm -rf "$STAGE/.background"
  hdiutil create -volname "Pigeon" -srcfolder "$STAGE" -ov -format UDZO "$DMG" >/dev/null
fi
hdiutil verify "$DMG" >/dev/null

if [ -n "$SIGN_ID" ]; then
  codesign --force --timestamp -s "$SIGN_ID" "$DMG"
  if [ -n "$NOTARY" ]; then
    xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY" --wait
    xcrun stapler staple "$DMG"
    spctl -a -t open --context context:primary-signature -vv "$DMG" || true
    NOTARIZED=1
  fi
fi

SIZE="$(du -h "$DMG" | awk '{print $1}')"
SHA="$(shasum -a 256 "$DMG" | awk '{print $1}')"
echo "已生成 $DMG ($SIZE)"
echo "SHA256: $SHA"
if [ "$LAYOUT" = "摆好了" ]; then
  echo "安装窗口：带背景图和箭头，图标已摆好"
else
  echo "注意：安装窗口没有背景图和箭头（${LAYOUT}），是普通的访达窗口。里面的东西齐全，能用。"
  echo "      要带背景：允许终端控制“访达”（系统设置 → 隐私与安全性 → 自动化），在有图形界面的机器上重跑"
fi
if [ "$NOTARIZED" -eq 0 ]; then
  echo ""
  echo "注意：这个安装包没有公证。别人下载后打开 Pigeon 会被系统拦下，要这样放行（dmg 里的“打不开时看这里 Read Me First.rtf”写了同样的步骤）："
  echo "  1. 把 Pigeon 拖进“应用程序”，双击打开一次，看到提示后点“完成”；"
  echo "  2. 打开 系统设置 → 隐私与安全性，拉到最下面，在 Pigeon 那一行点“仍要打开”，输入密码；"
  echo "  （macOS 15 起，右键“打开”已经不能绕过这个提示）"
fi
