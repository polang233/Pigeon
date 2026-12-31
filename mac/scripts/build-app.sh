#!/usr/bin/env bash
# 构建 build/Pigeon.app（release，arm64 + x86_64 通用二进制）。可重复运行。
#
# 签名：
# - 设了 PIGEON_SIGN_IDENTITY（例如 "Developer ID Application: 名字 (TEAMID)"）就用它签名，
#   带 hardened runtime（--options runtime）和时间戳，公证要求这两样。公证在 build-dmg.sh 里做。
#   这条路还没在有证书的机器上跑过。
# - 没设就照旧 ad-hoc 签名（codesign -s -）：自己用没问题，发给别人会被 Gatekeeper 拦，见结尾的提示。
#
# 其他环境变量：
# - PIGEON_BUILD_DIR：产物放哪，默认仓库的 build/（正在用的 build/Pigeon.app 开着时可以另指一个目录，免得把它删掉）
# - PIGEON_ARCHS：要编的架构，默认 "arm64 x86_64"；只要本机的写 "native"
set -euo pipefail

MAC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT_DIR="$(cd "$MAC_DIR/.." && pwd)"
BUILD_DIR="${PIGEON_BUILD_DIR:-$ROOT_DIR/build}"
APP="$BUILD_DIR/Pigeon.app"
CONTENTS="$APP/Contents"
ARCHS="${PIGEON_ARCHS:-arm64 x86_64}"
SIGN_ID="${PIGEON_SIGN_IDENTITY:-}"

# 安装器、状态栏和插件使用同一版本号（含预发布后缀）。系统版本键仅放数字。
VERSION="$(/usr/bin/plutil -extract version raw -o - "$ROOT_DIR/plugin/.claude-plugin/plugin.json")"
MARKET_VERSION="$(/usr/bin/plutil -extract plugins.0.version raw -o - "$ROOT_DIR/.claude-plugin/marketplace.json")"
if [[ "$VERSION" != "$MARKET_VERSION" || ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$ ]]; then
  echo '插件版本无效或与市场清单不一致。' >&2
  exit 1
fi

cd "$MAC_DIR"
ARCH_ARGS=()
if [ "$ARCHS" != "native" ]; then
  for a in $ARCHS; do ARCH_ARGS+=(--arch "$a"); done
fi
# PIGEON_PACKAGED：程序里不写源码目录。产物单独放，免得和平时的 release 编译互相覆盖
SWIFT_ARGS=(-c release --scratch-path "$MAC_DIR/.build/package" -Xswiftc -DPIGEON_PACKAGED ${ARCH_ARGS[@]+"${ARCH_ARGS[@]}"})
swift build "${SWIFT_ARGS[@]}"
BIN_DIR="$(swift build "${SWIFT_ARGS[@]}" --show-bin-path)"

rm -rf "$APP"
mkdir -p "$BUILD_DIR" "$CONTENTS/MacOS" "$CONTENTS/Resources"
cp "$BIN_DIR/Pigeon" "$CONTENTS/MacOS/Pigeon"
# 去掉调试符号（里面有中间文件的完整路径），再确认没有带出这台电脑的路径
strip -S "$CONTENTS/MacOS/Pigeon"
LEAKS="$(LC_ALL=C strings -a - "$CONTENTS/MacOS/Pigeon" | grep -F -e "$ROOT_DIR" -e "$HOME/" || true)"
if [ -n "$LEAKS" ]; then
  echo "程序里带有这台电脑的路径，停止打包：" >&2
  echo "$LEAKS" | head -5 >&2
  exit 1
fi

if [ -d "$ROOT_DIR/web" ]; then
  rsync -a --delete --exclude '.DS_Store' --exclude '/test/' --exclude '/README.md' --exclude '/art/local/' "$ROOT_DIR/web/" "$CONTENTS/Resources/web/"
else
  echo "警告：没有找到 $ROOT_DIR/web，应用里不会带网页文件" >&2
  mkdir -p "$CONTENTS/Resources/web"
fi

# 打包完整插件市场到应用内（不依赖用户保留源码仓库），同时提供自带命令行脚本
if [ -d "$ROOT_DIR/plugin" ]; then
  mkdir -p "$CONTENTS/Resources/plugin"
  rsync -a --delete --exclude '.DS_Store' --exclude '/tests/' "$ROOT_DIR/plugin/" "$CONTENTS/Resources/plugin/"
else
  echo "警告：没有找到 $ROOT_DIR/plugin，应用里不能自己派活" >&2
fi
if [ -f "$ROOT_DIR/.claude-plugin/marketplace.json" ]; then
  mkdir -p "$CONTENTS/Resources/.claude-plugin"
  cp "$ROOT_DIR/.claude-plugin/marketplace.json" "$CONTENTS/Resources/.claude-plugin/marketplace.json"
fi

# 菜单栏图标（单色模板图）
if [ -f "$MAC_DIR/Resources/MenuBarIcon.svg" ]; then
  cp "$MAC_DIR/Resources/MenuBarIcon.svg" "$CONTENTS/Resources/MenuBarIcon.svg"
fi

# 应用图标：.icns 给 macOS 14、15；装了 Xcode 时再把分层的 Pigeon.icon 编进 Assets.car，
# macOS 26 起深色、着色、透明外观由系统按层生成
ICON_KEY=""
if [ -f "$MAC_DIR/Resources/AppIcon.icns" ]; then
  cp "$MAC_DIR/Resources/AppIcon.icns" "$CONTENTS/Resources/AppIcon.icns"
  ICON_KEY="    <key>CFBundleIconFile</key>
    <string>AppIcon</string>"
fi
if [ -d "$MAC_DIR/Resources/Pigeon.icon" ] && xcrun --find actool >/dev/null 2>&1; then
  PARTIAL="$(mktemp -t pigeon-icon).plist"
  if xcrun actool "$MAC_DIR/Resources/Pigeon.icon" --compile "$CONTENTS/Resources" --app-icon Pigeon \
      --platform macosx --target-device mac --minimum-deployment-target 14.0 \
      --output-partial-info-plist "$PARTIAL" --output-format human-readable-text >/dev/null; then
    ICON_KEY="$ICON_KEY
    <key>CFBundleIconName</key>
    <string>Pigeon</string>"
  else
    echo "警告：分层图标编译失败，只用 AppIcon.icns" >&2
  fi
  rm -f "$PARTIAL"
  # actool 会顺手生成一份 Pigeon.icns，旧系统有 AppIcon.icns 就够了
  rm -f "$CONTENTS/Resources/Pigeon.icns"
fi

cat > "$CONTENTS/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleDevelopmentRegion</key>
    <string>zh_CN</string>
    <key>CFBundleExecutable</key>
    <string>Pigeon</string>
    <key>CFBundleIdentifier</key>
    <string>dev.polang.pigeon</string>
    <key>CFBundleInfoDictionaryVersion</key>
    <string>6.0</string>
    <key>CFBundleName</key>
    <string>Pigeon</string>
    <key>CFBundleDisplayName</key>
    <string>Pigeon</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>${VERSION%%-*}</string>
    <key>PigeonVersion</key>
    <string>$VERSION</string>
    <key>CFBundleVersion</key>
    <string>19</string>
$ICON_KEY
    <key>LSMinimumSystemVersion</key>
    <string>14.0</string>
    <key>LSApplicationCategoryType</key>
    <string>public.app-category.developer-tools</string>
    <key>NSHighResolutionCapable</key>
    <true/>
    <key>NSPrincipalClass</key>
    <string>NSApplication</string>
    <key>NSAppTransportSecurity</key>
    <dict>
        <key>NSAllowsLocalNetworking</key>
        <true/>
    </dict>
</dict>
</plist>
PLIST

plutil -lint "$CONTENTS/Info.plist" >/dev/null
echo "架构：$(lipo -archs "$CONTENTS/MacOS/Pigeon")"

if [ -n "$SIGN_ID" ]; then
  # 包里只有一个可执行文件（Resources 里都是脚本、网页、图片），不用 --deep
  codesign --force --options runtime --timestamp \
    --entitlements "$MAC_DIR/Resources/Pigeon.entitlements" -s "$SIGN_ID" "$APP"
  codesign --verify --strict --verbose=2 "$APP"
  echo "已用 $SIGN_ID 签名（hardened runtime）。还要公证：mac/scripts/build-dmg.sh 会做"
else
  codesign --force --deep -s - "$APP"
  echo "这是 ad-hoc 签名的本地测试包，没有经过 Apple 公证。"
  echo "      分发前请核对来源和摘要，参阅 https://support.apple.com/zh-cn/102445"
  echo "      要正式发布，设 PIGEON_SIGN_IDENTITY（Developer ID）再打包，见 mac/scripts/build-dmg.sh"
fi
echo "已生成 $APP"
