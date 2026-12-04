#!/bin/sh
# 图形界面启动的 Claude Code 可能没有终端里的 PATH。
if NODE=$(command -v node); then
    exec "$NODE" "$@"
fi

for NODE in '/opt/homebrew/bin/node' '/usr/local/bin/node'; do
    if [ -f "$NODE" ] && [ -x "$NODE" ]; then
        exec "$NODE" "$@"
    fi
done

if [ -n "${HOME:-}" ]; then
    for NODE in "$HOME/.volta/bin/node" "$HOME/.local/bin/node"; do
        if [ -f "$NODE" ] && [ -x "$NODE" ]; then
            exec "$NODE" "$@"
        fi
    done

    # nvm 的目录名带 v，按主版本、次版本和补丁号分别比较。
    nvm_dir=$HOME/.nvm/versions/node
    latest=$(
        PATH=/usr/bin:/bin
        for NODE in "$nvm_dir"/*/bin/node; do
            [ -f "$NODE" ] && [ -x "$NODE" ] || continue
            version=${NODE%/bin/node}
            version=${version##*/}
            printf '%s %s\n' "${version#v}" "$version"
        done | LC_ALL=C sort -t . -k 1,1nr -k 2,2nr -k 3,3nr | head -n 1
    )
    if [ -n "$latest" ]; then
        exec "$nvm_dir/${latest#* }/bin/node" "$@"
    fi

    for NODE in "$HOME/.fnm/aliases/default/bin/node" "$HOME/.asdf/shims/node" "$HOME/.local/share/mise/shims/node"; do
        if [ -f "$NODE" ] && [ -x "$NODE" ]; then
            exec "$NODE" "$@"
        fi
    done
fi

# 没装 Node 时读完 hook 输入，安静退出。
/bin/cat >/dev/null 2>&1
exit 0
