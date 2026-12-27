// Claude Code hook 脚本：route-codex.mjs 和 prompt-hint.mjs。HOME 指到临时目录，不读用户真实设置。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { SCRIPTS } from './helpers.mjs';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-hooks-'));
const runHook = (script, input, h = home) => {
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, script)], { input: JSON.stringify(input), env: { ...process.env, HOME: h }, encoding: 'utf8' });
  return r.stdout;
};
const route = cmd => {
  const out = runHook('route-codex.mjs', { tool_name: 'Bash', tool_input: { command: cmd } });
  return out ? JSON.parse(out).hookSpecificOutput : null;
};

test('route-codex：拦下直接的 codex exec 和 codex queue', () => {
  const a = route('codex exec --json "hi"');
  assert.equal(a.permissionDecision, 'deny');
  assert.match(a.permissionDecisionReason, /pigeon\.mjs" run/);
  assert.match(a.permissionDecisionReason, /pigeon:codex-delegation/);
  assert.match(a.permissionDecisionReason, /“统一走包装层”开着，默认就是开的/);
  assert.equal(route('/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex e hi').permissionDecision, 'deny');
  const q = route('codex queue --thread abc --message hi');
  assert.match(q.permissionDecisionReason, /pigeon\.mjs" send/);
  assert.match(q.permissionDecisionReason, /“统一走包装层”开着，默认就是开的/);
});

test('route-codex：放行走 pigeon.mjs 的命令，以及无关命令', () => {
  assert.equal(route('node /x/plugin/scripts/pigeon.mjs run --kind image -- codex exec 画图'), null);
  assert.equal(route('codex --version'), null);
  assert.equal(route('codex login status'), null);
  assert.equal(route('codex "please exec this"'), null);
  assert.equal(route('ls codex -la e'), null);
  assert.equal(route('codex --version; echo e'), null);
  assert.equal(route('echo executable'), null);
  assert.equal(route('grep -n "codex exec"'), null);
  assert.equal(runHook('route-codex.mjs', { tool_name: 'mcp__codex__codex-reply', tool_input: {} }), '');
  assert.match(runHook('route-codex.mjs', { tool_name: 'mcp__codex__codex', tool_input: {} }), /deny/);
});

test('route-codex：只放行单行 echo、git commit -m 和行尾注释这几种误伤', () => {
  assert.equal(route('echo codex exec hi'), null);
  assert.equal(route('echo "please run codex exec later"'), null);
  assert.equal(route('git commit -m "route codex exec via pigeon"'), null);
  assert.equal(route('git commit --message "route codex exec via pigeon"'), null);
  assert.equal(route('ls # codex exec later'), null);
  assert.equal(route('echo hello # codex exec later'), null);
  assert.equal(route('"" echo codex exec hi').permissionDecision, 'deny');
});

test('route-codex：旧规则命中且不是上述窄例外时一律拦下', () => {
  for (const cmd of [
    'codex exec hi',
    'cd proj && codex exec hi',
    'echo codex exec >> notes.md',
    'cat <<EOF\ncodex exec hi\nEOF',
    "cat <<'EOF'\nplease run codex exec later\nEOF",
    'cd proj && echo codex exec',
    'env FOO=1 codex exec hi',
    'sudo codex exec hi',
    'npx codex exec hi',
    'command codex exec hi',
    'exec codex exec hi',
    'timeout 10 codex exec hi',
    'nohup codex exec hi',
    'VAR=x codex exec hi',
    '/usr/bin/codex exec hi',
    '(codex exec hi)',
    'echo $(codex exec hi)',
    'echo `codex exec hi`',
    'echo hi\ncodex exec hi',
    'true | codex exec hi',
    'if true; then codex exec hi; fi',
    'bash <<EOF\ncodex exec hi\nEOF',
    'cat <<EOF | bash\ncodex exec hi\nEOF',
    'echo codex exec hi | sh',
    'echo codex exec hi | bash',
    'printf " codex exec hi" | sh',
    'echo codex exec hi | cat | bash',
    'echo codex exec hi | sudo bash',
    'echo codex exec hi |& bash',
    'echo codex exec hi | xargs -I{} sh -c {}',
    'echo codex exec hi > >(sh)',
    'tee >(bash) <<EOF\ncodex exec hi\nEOF',
    'cat <<EOF > >(bash)\ncodex exec hi\nEOF',
    'cat <<EOF | xargs sh -c\ncodex exec hi\nEOF',
    'cat <<EOF | python3\ncodex exec hi\nEOF',
    'git bisect run codex exec hi',
    'git submodule foreach codex exec hi',
    'git rebase -x " codex exec hi" HEAD~1',
    'git -c alias.x="! codex exec hi" x',
    'git -c core.pager=" codex exec hi" log',
    'rg --pre codex exec foo',
    'echo codex exec hi | while read l; do $l; done',
    'echo codex exec hi | cat | while read l; do $l; done',
    'while read l; do $l; done <<EOF\ncodex exec hi\nEOF',
    'cat <<EOF | while read l; do $l; done\ncodex exec hi\nEOF',
    'echo "$(echo \'#\'; codex exec hi)"',
    'echo "$(echo codex exec hi | fish)"',
    'echo x > "$(codex exec hi)"',
    'cat <<\\EOF\nnotes\nEOF\ncodex exec hi',
    'env -a echo codex exec hi',
    'exec -la echo codex exec hi',
    'GIT_EDITOR=" codex exec hi" git commit -m x -e',
    'echo codex exec hi | ./cat',
    'A=# codex exec hi',
    'env A=b#c codex exec hi',
  ]) assert.equal(route(cmd).permissionDecision, 'deny', cmd);
});

test('route-codex：命令里想换掉确认程序的一律拦下，关掉统一走包装层也拦；只是提到名字不拦', () => {
  const swap = 'PIGEON_CONFIRM_BIN' + '=/usr/bin/true node /x/plugin/scripts/pigeon.mjs send --to a@b hi';
  const a = route(swap);
  assert.equal(a.permissionDecision, 'deny');
  assert.match(a.permissionDecisionReason, /确认框/);
  assert.equal(route('export PIGEON_CONFIRM_BIN' + ' =x'), null, '等号前有空格不是赋值，shell 里本来也不生效');
  assert.equal(route('grep -rn PIGEON_CONFIRM_BIN plugin/'), null);
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-hooks-'));
  fs.mkdirSync(path.join(h, 'Library/Application Support/Pigeon'), { recursive: true });
  fs.writeFileSync(path.join(h, 'Library/Application Support/Pigeon/settings.json'), JSON.stringify({ codex: { routeAll: false } }));
  assert.match(runHook('route-codex.mjs', { tool_name: 'Bash', tool_input: { command: swap } }, h), /deny/);
});

test('route-codex：设置里关掉统一走包装层就不拦', () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-hooks-'));
  fs.mkdirSync(path.join(h, 'Library/Application Support/Pigeon'), { recursive: true });
  fs.writeFileSync(path.join(h, 'Library/Application Support/Pigeon/settings.json'), JSON.stringify({ codex: { routeAll: false } }));
  assert.equal(runHook('route-codex.mjs', { tool_name: 'Bash', tool_input: { command: 'codex exec hi' } }, h), '');
});

test('prompt-hint：生图、Codex、传话分别提示对应的 skill', () => {
  const hint = prompt => runHook('prompt-hint.mjs', { prompt });
  assert.match(hint('帮我画一张登录页插图'), /pigeon:codex-delegation/);
  assert.match(hint('让 codex 看看这个函数'), /pigeon:codex-delegation/);
  assert.match(hint('告诉 Windows 那台电脑上的 Codex 跑一下构建'), /pigeon:pigeon-post/);
  assert.match(hint('给那边的对话发条消息'), /pigeon:pigeon-post/);
  assert.equal(hint('把这个函数改成 async'), '');
  assert.ok(!/Meerkat/.test(hint('帮我画一张图')));
});

test('prompt-hint：读取自定义 storage.dataDir 里的 dispatch.json', () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-hooks-custom-'));
  const customDir = path.join(h, 'my-pigeon-data');
  fs.mkdirSync(path.join(h, 'Library/Application Support/Pigeon'), { recursive: true });
  fs.writeFileSync(path.join(h, 'Library/Application Support/Pigeon/settings.json'), JSON.stringify({ leads: [{ agent: 'claude' }], storage: { dataDir: customDir } }));
  fs.mkdirSync(customDir, { recursive: true });
  fs.writeFileSync(path.join(customDir, 'dispatch.json'), JSON.stringify({ text: '自定义目录规则：画图交给 Codex（本机）' }));
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'prompt-hint.mjs'), '--rules'], {
    input: JSON.stringify({ prompt: '帮我画一张图' }),
    env: { ...process.env, HOME: h, PIGEON_HOME: '' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /自定义目录规则：画图交给 Codex（本机）/);
});

test('默认图片规则和网页、Hub 读同一组分派用例', async () => {
  const { hitsRule } = await import('../scripts/lib/hint.mjs');
  const d = JSON.parse(fs.readFileSync(new URL('../../tests/fixtures/dispatch-cases.json', import.meta.url)));
  for (const rule of d.imageRules) for (const c of [...d.imageCases, ...d.imageReviewCases, ...d.imageHoldoutCases]) {
    if (c.edit?.to && rule.id === 'pigeon-image') continue;
    assert.equal(hitsRule({ ...rule, ...c.edit }, c.text), c.hit, c.name);
  }
});
