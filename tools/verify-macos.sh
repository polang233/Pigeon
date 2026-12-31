#!/bin/bash -p
set -euo pipefail
umask 077

usage() {
  /bin/cat <<'EOF'
用法：/bin/bash -p tools/verify-macos.sh [--all | --quick | --only 项目]
  --all     默认。运行 web、plugin、swift、notch、package、e2e
  --quick   运行 web（含简中、繁中、英文词表）
  --only    web | plugin | swift | notch | package | e2e（自动先打包）
EOF
}

die() { printf '%s\n' "$*" >&2; exit 1; }

case "$#:${1-}" in
  0:|1:--all) steps=(web plugin swift notch package e2e) ;;
  1:--quick) steps=(web) ;;
  2:--only)
    case "$2" in
      web|plugin|swift|notch|package) steps=("$2") ;;
      e2e) steps=(package e2e) ;;
      *) usage >&2; exit 2 ;;
    esac ;;
  1:--help|1:-h) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac

path_node=$(type -P node || true)
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
unset CDPATH
[[ $(uname -s) == Darwin && $(uname -m) == arm64 ]] || die '需要 Apple silicon macOS 和原生 arm64 shell。'

root=$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
temp_parent=$root
for component in .local cloud macos; do
  temp_parent=$temp_parent/$component
  [[ ! -L $temp_parent ]] || die '临时目录的路径不能包含软链接。'
  if [[ ! -d $temp_parent ]]; then
    mkdir -- "$temp_parent" || [[ -d $temp_parent && ! -L $temp_parent ]]
  fi
done
[[ $(cd -P -- "$temp_parent" && pwd -P) == "$temp_parent" ]] || die '临时目录必须位于当前仓库的 .local/cloud/macos/。'

run_dir=
step_pid=
cleanup() {
  local status=$?
  trap - EXIT
  trap '' HUP INT TERM
  if [[ -n $step_pid ]]; then
    kill -TERM -- "-$step_pid" 2>/dev/null || true
    wait "$step_pid" 2>/dev/null || true
  fi
  if [[ -n $run_dir && ${run_dir%/*} == "$temp_parent" && ${run_dir##*/} == verify.* ]]; then
    if [[ $(cd -P -- "$temp_parent" && pwd -P) != "$temp_parent" ]] || ! rm -rf -- "$run_dir"; then
      printf '%s\n' '无法清理本次验证目录。' >&2
      status=1
    fi
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
run_dir=$(mktemp -d "$temp_parent/verify.XXXXXXXX")
snapshot=$run_dir/source
bin_dir=$run_dir/bin
app=$run_dir/product/Pigeon.app
port=1
stage_dir=$run_dir/setup
mkdir -- "$bin_dir" "$snapshot" "$stage_dir"
mkdir -- "$stage_dir/home" "$stage_dir/tmp"

clean() {
  /usr/bin/env -i PATH="$bin_dir:/usr/bin:/bin:/usr/sbin:/sbin" \
    HOME="$stage_dir/home" CFFIXED_USER_HOME="$stage_dir/home" TMPDIR="$stage_dir/tmp" \
    XDG_CACHE_HOME="$stage_dir/home/.cache" LANG=en_US.UTF-8 xcrun_nocache=1 \
    CLANG_MODULE_CACHE_PATH="$stage_dir/tmp/clang" SWIFTPM_MODULECACHE_OVERRIDE="$stage_dir/tmp/swiftpm" \
    GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_OPTIONAL_LOCKS=0 GIT_CEILING_DIRECTORIES="$run_dir" GIT_ALLOW_PROTOCOL= \
    PIGEON_PORT="$port" PIGEON_HEADLESS=1 PIGEON_NO_WAKE=1 PIGEON_APP_RUNNING=0 PIGEON_SYSTEM_LANGS=zh-Hans \
    PIGEON_BIN_DIRS="$bin_dir" PIGEON_APPS_DIRS="$stage_dir/home/Applications" \
    PIGEON_APPLICATIONS_DIR="$stage_dir/home/Applications" PIGEON_CONFIRM_BIN=/usr/bin/false MAGPIE_PORT=1 "$@"
}

cd -- "$stage_dir"
# 只提取 Node 的可执行文件。测试的 PATH 不包含调用者的目录、shim 或 agent 命令。
node_binary=
for node_entry in "$path_node" /opt/homebrew/bin/node /usr/local/bin/node; do
  [[ $node_entry == /* && -x $node_entry ]] || continue
  if node_binary=$(clean "$node_entry" -p '
    const [major, minor] = process.versions.node.split(".").map(Number);
    if (process.arch !== "arm64" || major < 22 || (major === 22 && minor < 15)) process.exit(1);
    process.execPath
  ' 2>/dev/null) && [[ $node_binary == /* && -x $node_binary ]]; then
    break
  fi
  node_binary=
done
[[ -n $node_binary ]] || die '需要原生 arm64 Node.js 22.15 或更新版本。'
ln -s -- "$node_binary" "$bin_dir/node"
ln -s -- /usr/bin/false "$bin_dir/open"

# Git 工作区复制指定源码目录里的文件，跳过忽略项。源码归档可直接按目录枚举。
inputs=(mac web plugin core windows tests/fixtures tests/e2e .claude-plugin/marketplace.json
  tools/ext-catalog.mjs tools/i18n.mjs tools/preview.mjs tools/preview.test.mjs)
manifest=
if [[ -e $root/.git || -L $root/.git ]]; then
  manifest=$run_dir/files
  clean git -C "$root" -c core.excludesFile=/dev/null ls-files --cached --others --exclude-standard \
    --deduplicate -z -- "${inputs[@]}" > "$manifest"
fi
clean node - "$root" "$snapshot" "$manifest" "${inputs[@]}" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const [root, dest, manifest, ...inputs] = process.argv.slice(2);

function copy(name, archive) {
  const from = path.join(root, name), to = path.join(dest, name);
  const stat = fs.lstatSync(from);
  if (stat.isSymbolicLink() || fs.realpathSync(from) !== from) {
    throw new Error(`验证输入必须是仓库内的普通文件：${name}`);
  }
  if (archive && stat.isDirectory()) {
    for (const entry of fs.readdirSync(from)) {
      const child = path.join(name, entry);
      if (entry.startsWith('.') && child !== 'plugin/.claude-plugin') continue;
      if (child === 'web/art/local' || /^(?:build|node_modules|xcuserdata)$/.test(entry) || entry.endsWith('.local.md')) continue;
      copy(child, archive);
    }
    return;
  }
  if (!stat.isFile()) throw new Error(`验证输入必须是普通文件：${name}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
}

const names = manifest ? fs.readFileSync(manifest, 'utf8').split('\0').filter(Boolean) : inputs;
for (const name of names) copy(name, !manifest);
JS

# 由内核分配专用回环端口，后续测试夹具也各用自己的端口。
port=$(clean node -e '
  const net = require("node:net");
  function pick() {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => port === 47321 ? pick() : console.log(port));
    });
  }
  pick();
')
printf '系统 macOS %s (%s) · Node %s · PIGEON_PORT=%s\n' "$(sw_vers -productVersion)" "$(uname -m)" "$(clean node --version)" "$port"
cd -- "$snapshot"

# 有些兼容分支会查找绝对路径，单靠 PATH 无法隔离。含派活夹具的套件只在干净环境运行。
check_agent_fallbacks() {
  local dir name
  for dir in /opt/homebrew/bin /usr/local/bin /usr/bin /bin; do
    for name in codex claude dsh agy mmx cursor-agent gemini copilot opencode; do
      [[ ! -x $dir/$name ]] || die '检测到测试可能使用的系统级 agent CLI，请在干净的云端 macOS 执行该项。'
    done
  done
  for name in '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex' \
    '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex' \
    '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'; do
    [[ ! -x $name ]] || die '检测到测试可能使用的桌面应用内 CLI，请在干净的云端 macOS 执行该项。'
  done
}

web() {
  clean node tools/i18n.mjs check
  clean node --test web/test/*.test.mjs tools/preview.test.mjs
}

plugin() {
  check_agent_fallbacks
  clean node --test --test-concurrency=4 plugin/tests/*.test.mjs
}

swift_suite() {
  clean xcrun swift --version
  clean xcrun swift test --package-path "$1" --scratch-path "$stage_dir/build" --jobs 4
}

package() {
  clean xcodebuild -version
  clean env PIGEON_BUILD_DIR="$run_dir/product" PIGEON_ARCHS=arm64 /bin/bash -p mac/scripts/build-app.sh
  [[ $(clean lipo -archs "$app/Contents/MacOS/Pigeon") == arm64 ]] || die 'Pigeon.app 必须只包含 arm64。'
  clean codesign --verify --deep --strict "$app"
  [[ $(clean codesign --display --verbose=2 "$app" 2>&1) == *Signature=adhoc* ]] || die 'Pigeon.app 必须使用 ad-hoc 签名。'
  local file
  for file in web/index.html web/i18n/{zh-Hans,zh-Hant,en}.json plugin/scripts/{pigeon,mcp}.mjs .claude-plugin/marketplace.json; do
    [[ -s $app/Contents/Resources/$file ]] || die "应用包缺少资源 $file"
  done
}

e2e() {
  check_agent_fallbacks
  # 夹具直接使用各自的临时 HOME、TMPDIR 与动态回环端口。
  clean env PIGEON_TEST_APP="$app" PIGEON_TEST_BIN="$app/Contents/MacOS/Pigeon" \
    node --test --test-concurrency=1 tests/e2e/*.test.mjs
}

failed=0
package_ok=0
# 让中断处理可以向本次前台测试所在的进程组发信号。
set -m
for step in "${steps[@]}"; do
  if [[ $step == e2e && $package_ok == 0 ]]; then
    printf '\n[跳过] e2e（打包未通过）\n'
    continue
  fi
  stage_dir=$run_dir/$step
  mkdir -p -- "$stage_dir/home" "$stage_dir/tmp"
  printf '\n[运行] %s\n' "$step"
  (
    case "$step" in
      swift) check_agent_fallbacks; swift_suite mac ;;
      notch) swift_suite mac/Notch ;;
      *) "$step" ;;
    esac
  ) &
  step_pid=$!
  if wait "$step_pid"; then
    printf '[通过] %s\n' "$step"
    if [[ $step == package ]]; then package_ok=1; fi
  else
    printf '[失败] %s（退出码 %s）\n' "$step" "$?" >&2
    failed=1
  fi
  step_pid=
done
exit "$failed"
