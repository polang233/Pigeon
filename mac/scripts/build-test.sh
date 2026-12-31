#!/usr/bin/env bash
# 打一个可以和正式版同时开着的测试版：build/test/Pigeon 测试版.app。
# 数据放在旁边的 home/，端口、应用标识和名字都和正式版不同，不会动真实的设置、任务记录和 agent 配置。
# 主目录是隔离的，各家命令行在里面是没登录的状态。要用真实账号试，请用 build-dmg.sh 打正式包。
# 用法：mac/scripts/build-test.sh [--skip-build]
#   默认只编本机芯片，快一些。PIGEON_ARCHS、PIGEON_BUILD_DIR 和 build-app.sh 一样，PIGEON_TEST_PORT 改端口（默认 47421）。
set -euo pipefail

MAC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PIGEON_BUILD_DIR="${PIGEON_BUILD_DIR:-$(cd "$MAC_DIR/.." && pwd)/build/test}"
export PIGEON_ARCHS="${PIGEON_ARCHS:-native}"
PORT="${PIGEON_TEST_PORT:-47421}"
[[ "$PORT" =~ ^[0-9]{4,5}$ ]] && [ "$PORT" -ge 1024 ] && [ "$PORT" -le 65535 ] && [ "$PORT" -ne 47321 ] || { echo '端口无效，或和正式版相同' >&2; exit 64; }
case "${1:-}" in
  "") bash "$MAC_DIR/scripts/build-app.sh" ;;
  --skip-build) ;;
  *) echo "未知参数: $1" >&2; exit 64 ;;
esac

SRC="$PIGEON_BUILD_DIR/Pigeon.app"
APP="$PIGEON_BUILD_DIR/Pigeon 测试版.app"
[ -d "$SRC" ] || { echo "没找到 $SRC" >&2; exit 1; }
if pgrep -f "$APP/Contents/MacOS/" >/dev/null; then echo '测试版开着，请先退出' >&2; exit 1; fi
rm -rf "$APP"
ditto "$SRC" "$APP"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/pigeon-test.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
# LSEnvironment 换不掉 HOME，所以用一个小启动器先设好环境，再换成真正的程序
cat > "$WORK/launcher.c" <<'C'
#include <libgen.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
extern char **environ;
int main(int argc, char **argv) {
  char raw[PATH_MAX], self[PATH_MAX], dir[PATH_MAX], home[PATH_MAX], bin[PATH_MAX];
  uint32_t size = sizeof raw;
  (void)argc;
  if (_NSGetExecutablePath(raw, &size) || !realpath(raw, self)) return 1;
  char *slash = strrchr(self, '/');
  if (!slash) return 1;
  *slash = 0;
  if (snprintf(bin, sizeof bin, "%s/Pigeon", self) >= (int)sizeof bin) return 1;
  /* MacOS → Contents → 应用 → 所在目录 */
  strcpy(dir, self);
  for (int i = 0; i < 3; i++) { char *p = strrchr(dir, '/'); if (!p) return 1; *p = 0; }
  if (snprintf(home, sizeof home, "%s/home", dir) >= (int)sizeof home) return 1;
  mkdir(home, 0700);
  if (access(home, W_OK)) { fprintf(stderr, "测试主目录不可写：%s\n", home); return 1; }
  /* 清掉会指回真实目录的变量 */
  static const char *drop[] = {"PIGEON_", "CLAUDE_", "CODEX_", "XDG_", 0};
  for (int again = 1; again;) {
    again = 0;
    for (char **e = environ; *e && !again; e++) for (int i = 0; drop[i]; i++) if (!strncmp(*e, drop[i], strlen(drop[i]))) {
      char name[256]; size_t n = strcspn(*e, "=");
      if (n >= sizeof name) return 1;
      memcpy(name, *e, n); name[n] = 0; unsetenv(name); again = 1; break;
    }
  }
  if (setenv("HOME", home, 1) || setenv("CFFIXED_USER_HOME", home, 1) || setenv("PIGEON_PORT", PORT, 1)) return 1;
  argv[0] = bin;
  execv(bin, argv);
  perror("Pigeon");
  return 1;
}
C
ARCH_ARGS=()
for a in $(lipo -archs "$APP/Contents/MacOS/Pigeon"); do ARCH_ARGS+=(-arch "$a"); done
cc -Os -Wall -mmacosx-version-min=14.0 "${ARCH_ARGS[@]}" "-DPORT=\"$PORT\"" -o "$APP/Contents/MacOS/PigeonTest" "$WORK/launcher.c"

PLIST="$APP/Contents/Info.plist"
plutil -replace CFBundleExecutable -string PigeonTest "$PLIST"
plutil -replace CFBundleIdentifier -string dev.polang.pigeon.test "$PLIST"
plutil -replace CFBundleName -string 'Pigeon 测试版' "$PLIST"
plutil -replace CFBundleDisplayName -string 'Pigeon 测试版' "$PLIST"
codesign --force --deep -s - "$APP"
codesign --verify --strict "$APP"
echo "已生成 $APP"
echo "数据：$PIGEON_BUILD_DIR/home  端口：$PORT"
