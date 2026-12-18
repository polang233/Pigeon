import test from 'node:test';
import assert from 'node:assert/strict';
import { jsonFind, jsonAdd, jsonRemove, tomlFind, tomlAdd, tomlRemove, jsonSetString, tomlSetString, jsonFindHookCommands, jsonUpdateHookCommands } from '../scripts/lib/cfgedit.mjs';
import { setLang } from '../scripts/lib/i18n.mjs';

// 报错跟着界面语言走：这里按简体断言，不随跑测试的机器变
setLang('zh-Hans');

const mcp = ['mcpServers'];
const nested = ['mcp', 'servers'];
const jsonValue = { command: '/x/"pigeon"\\mcp', args: ['--client', 'codex'], env: { '名字': '//{' } };

// 独立地过滤 JSONC 的注释和末尾逗号，再交给 JSON.parse。
function readJsonc(text) {
  if (!text?.trim()) return {};
  const tokens = text.match(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|\s+|./gs);
  const content = tokens.filter(token => !/^(?:\s|\/\/|\/\*)/.test(token));
  return JSON.parse(content.filter((token, i) => token !== ',' || !['}', ']'].includes(content[i + 1])).join(''));
}

function jsonRoundTrip(original, path, value) {
  const name = 'pigeon';
  assert.deepEqual(jsonFind(original, path, name), { present: false, value: undefined });
  assert.deepEqual(jsonRemove(original, path, name), { text: original, removed: false });
  const before = readJsonc(original);
  let container = before;
  let createdLevels = 0;
  for (const key of path) {
    if (!Object.hasOwn(container, key)) {
      Object.defineProperty(container, key, { value: {}, enumerable: true });
      createdLevels++;
    }
    container = container[key];
  }
  const blank = original === null || !original.replace(/^\uFEFF/, '').trim();
  container[name] = value;

  const added = jsonAdd(original, path, name, value);
  // 没有文件或只有空白：当成新建，移除时返回 null，原来的空白文件由调用方从台账的备份里还原
  assert.equal(added.createdFile, blank);
  assert.equal(added.createdContainer, createdLevels > 0);
  assert.equal(added.createdLevels, createdLevels);
  assert.equal(added.replaced, false);
  assert.deepEqual(jsonFind(added.text, path, name), { present: true, value });
  assert.deepEqual(readJsonc(added.text), before);
  assert.deepEqual(jsonRemove(added.text, path, name, {
    dropEmptyContainer: added.createdLevels,
    dropEmptyFile: added.createdFile,
  }), { text: blank ? null : original, removed: true });
  return added.text;
}

const jsonFixtures = [
  ['新文件', null],
  ['空串', ''],
  ['只有空白', '  \t\r\n\r\n '],
  ['只有 BOM 和空白', '\uFEFF\n  '],
  ['空根对象', '{}'],
  ['空根对象内外有空白', '\r\n{\r\n\t \r\n}\t'],
  ['已有空容器', '{"mcpServers": {}}'],
  ['多行文件里的空容器（Cursor 默认）', '{\n  "mcpServers": {}\n}\n'],
  ['tab 缩进的空容器', '{\n\t"servers": {},\n\t"inputs": []\n}', ['servers']],
  ['空容器只有注释', '{\n  "mcpServers": { // 放服务\n    /* 暂无 */\n  }\n}\n'],
  ['一行容器且文件没有末尾换行', '{"mcpServers": {"a": {"command": "x"}}}'],
  ['容器不在最后', '{"mcpServers":{"a":{"command":"x"}},"后面": [1, true, null]}'],
  ['没有容器', '{\n  "theme": "dark"\n}\n'],
  ['字符串里的斜杠、花括号、转义引号和中文键', '{"mcpServers":{"中文":{"command":"x//{ \\"引号\\"","url":"https://x/y"}}}'],
  ['行注释、块注释和末尾逗号', [
    '// 文件说明',
    '{',
    '  "mcpServers": { /* 容器说明 */',
    '    // 现有服务',
    '    "a": {"command":"x","args":["--foo",],}, // 行尾说明',
    '    /* 容器尾部 */',
    '  },',
    '  "其他": []',
    '}\n',
  ].join('\n')],
  ['末项无逗号但有行尾注释', '{\n  "mcpServers": {\n    "a": 1 // 跟着 a\n  }\n}\n'],
  ['末项有逗号和行尾注释', '{\r\n  "mcpServers": {\r\n    "a": 1, // 跟着 a\r\n  }\r\n}\r\n'],
  ['tab 缩进', '{\n\t"mcpServers": {\n\t\t"a": 1\n\t}\n}\n'],
  ['四空格缩进', '{\n    "mcpServers": {\n        "a": 1\n    }\n}\n'],
  ['VS Code 的 servers 和 inputs', '{"servers": {"a": {"command": "x"}}, "inputs": []}', ['servers']],
  ['两层路径都存在', '{\n  "mcp": {\n    "servers": {"a": 1},\n    "other": 2\n  }\n}\n', nested],
  ['两层路径只缺容器，保留空父对象', '{"mcp": {}}', nested],
  ['已有父对象碰巧使用了相同的冒号空格', '{"mcp"   : {}}', nested],
  ['已有容器碰巧使用了相同的冒号空格', '{"mcpServers"  : {}}'],
  ['两层路径只缺容器，父对象有其他成员', '{"mcp": {"theme": true,}}', nested],
  ['两层路径都要创建', '{\n  "other": true\n}\n', nested],
  ['空根对象里创建两层路径', '{  }', nested],
  ['空白文件里创建两层路径', '\n\t', nested],
  ['新文件里创建两层路径', null, nested],
];

for (const [label, original, path = mcp] of jsonFixtures) {
  test('JSONC 逐字往返：' + label, () => jsonRoundTrip(original, path, jsonValue));
}

test('JSONC 插入沿用缩进和行尾，末项的行尾注释留在原行', () => {
  for (const [indent, eol] of [['\t', '\n'], ['    ', '\r\n']]) {
    for (const comma of ['', ',']) {
      const original = ['{', indent + '"mcpServers": {', indent.repeat(2) + '"a": 1' + comma + ' // 跟着 a',
        indent + '}', '}', ''].join(eol);
      const added = jsonRoundTrip(original, mcp, { command: 'x' });
      const expected = ['{', indent + '"mcpServers": {', indent.repeat(2) + '"a": 1, // 跟着 a',
        indent.repeat(2) + '"pigeon": {', indent.repeat(3) + '"command": "x"',
        indent.repeat(2) + '}' + comma, indent + '}', '}', ''].join(eol);
      assert.equal(added, expected);
    }
  }
  assert.equal(jsonAdd(null, mcp, 'pigeon', { command: '/x' }).text,
    '{\n  "mcpServers": {\n    "pigeon": {\n      "command": "/x"\n    }\n  }\n}\n');
});

const entry = { command: '/local/pigeon-mcp', args: ['--client', 'codex', '--place', 'config'] };

test('JSONC 重加只补参数，保留工具限制、超时、环境变量、转义键、注释与尾逗号', () => {
  const before = '{\r\n\t"mcpServers": {\r\n\t\t"a": 9,\r\n\t\t// 替换前\r\n\t\t"pige\\u006fn" /* 键 */ : /* 值 */ ';
  const after = ', // 替换后\r\n\t\t"b": "https://x",\r\n\t},\r\n\t"其他": { "顺序": true }\r\n}';
  const old = before + [
    '{ "command": "/local/pigeon-mcp", // 我的入口',
    '\t\t\t"ar\\u0067s": [ /* 参数 */ "--client", "cod\\u0065x", // 身份',
    '\t\t\t], "disabledTools": ["pigeon_send"], "timeout": 1e3,',
    '\t\t\t"env": {"command": "别动", "args": ["codex"]}, /* 自定义 */ }',
  ].join('\r\n') + after;
  const added = jsonAdd(old, mcp, 'pigeon', entry);
  assert.deepEqual(added, {
    text: old.replace('"cod\\u0065x",', '"cod\\u0065x", "--place", "config",'),
    createdFile: false, createdContainer: false, replaced: true,
  });
  assert.deepEqual(readJsonc(added.text).mcpServers.pigeon, { ...readJsonc(old).mcpServers.pigeon, ...entry });
  assert.equal(jsonAdd(added.text, mcp, 'pigeon', entry).text, added.text);
  assert.deepEqual(jsonRemove(added.text, mcp, 'pigeon'), jsonRemove(old, mcp, 'pigeon'));
});

test('JSONC 重加 VS Code 时只补缺少的 type 和位置，不改已配好的参数顺序', () => {
  const wanted = { ...entry, type: 'stdio', args: ['--client', 'copilot', '--place', 'config'] };
  const old = '{"servers":{"pigeon":{"command":"/local/pigeon-mcp","args":["--client", "copilot"] // 末行\n}}}';
  const result = jsonAdd(old, ['servers'], 'pigeon', wanted);
  assert.deepEqual(readJsonc(result.text).servers.pigeon, wanted);
  assert.match(result.text, /\/\/ 末行\n/);
  const reordered = result.text.replace('"--client", "copilot", "--place", "config"', '"--place","config", "--client","copilot"');
  assert.notEqual(reordered, result.text);
  assert.equal(jsonAdd(reordered, ['servers'], 'pigeon', wanted).text, reordered);
});

test('JSONC 删除首项、中间项、末项时只删一个逗号，保留前后注释', () => {
  const cases = [
    ['{"mcpServers":{ /* 上面 */ "pigeon":null /* 后面 */, "a":1}}',
      '{"mcpServers":{ /* 上面 */ /* 后面 */ "a":1}}'],
    ['{"mcpServers":{"a":1, // 上面\n  "pigeon":false, // 后面\n  "b":2,}}',
      '{"mcpServers":{"a":1, // 上面\n // 后面\n  "b":2,}}'],
    ['{"mcpServers":{"a":1, /* 上面 */ "pigeon":0 /* 后面 */}}',
      '{"mcpServers":{"a":1 /* 上面 */ /* 后面 */}}'],
    ['{"mcpServers":{"a":1,"pigeon":[] /* 后面 */,}}',
      '{"mcpServers":{"a":1, /* 后面 */}}'],
  ];
  for (const [original, expected] of cases) {
    assert.equal(jsonFind(original, mcp, 'pigeon').present, true);
    const result = jsonRemove(original, mcp, 'pigeon');
    assert.deepEqual(result, { text: expected, removed: true });
    assert.equal(jsonFind(result.text, mcp, 'pigeon').present, false);
  }
});

test('JSONC 删除空容器时保留容器里的注释，按选项删除空根对象', () => {
  const original = '{"mcpServers" /* 键旁 */ : {"pigeon": {}, /* 容器里 */}, "其他": 1}';
  const result = jsonRemove(original, mcp, 'pigeon', { dropEmptyContainer: true, dropEmptyFile: true });
  assert.deepEqual(readJsonc(result.text), { '其他': 1 });
  assert.match(result.text, /\/\* 键旁 \*\/.*\/\* 容器里 \*\//);
  assert.deepEqual(jsonRemove('{"mcpServers":{"pigeon":null}}', mcp, 'pigeon', { dropEmptyFile: true }),
    { text: '{"mcpServers":{}}', removed: true });
  assert.deepEqual(jsonRemove('{"mcpServers":{"pigeon":null}}', mcp, 'pigeon', {
    dropEmptyContainer: true, dropEmptyFile: true,
  }), { text: null, removed: true });
});

test('JSONC 普通键名不会和对象原型混淆', () => {
  jsonRoundTrip('{"__proto__":{"constructor":[]}}', ['__proto__'], {
    ['__proto__']: { command: 'x' }, constructor: 'y',
  });
  const text = jsonAdd('{}', ['服务器'], '"引号"\\键', false).text;
  assert.deepEqual(jsonFind(text, ['服务器'], '"引号"\\键'), { present: true, value: false });
});

test('JSONC 拒绝坏语法、错误的容器类型和任何对象里的重复键', () => {
  const cases = [
    ['[]', /根值不是对象/],
    ['"x"', /根值不是对象/],
    ['null', /根值不是对象/],
    ['{"mcpServers":[]}', /mcpServers .*不是对象/],
    ['{"mcpServers":"x"}', /mcpServers .*不是对象/],
    ['{"mcp":{"servers":null}}', /mcp\.servers .*不是对象/, nested],
    ['{"mcp":false}', /mcp .*不是对象/, nested],
    ['{"mcpServers":{"pigeon":1,,"a":2}}', /JSON 配置第 1 行/],
    ['{"mcpServers":{"a":01}}', /JSON 配置第 1 行/],
    ['{"mcpServers":{"a":"\\q"}}', /无效的字符串/],
    ['{"mcpServers":{"a":[1 2]}}', /缺少逗号/],
    ['{"mcpServers": {} /* 未结束', /未结束的块注释/],
    ['{"mcpServers": {}} true', /多余的内容/],
    ['{"mcpServers":{"pigeon":1,"pigeon":2}}', /重复的键 "pigeon"/],
    ['{"mcpServers":{},"mcp\\u0053ervers":{}}', /重复的键 "mcpServers"/],
    ['{"mcpServers":{},"其他":[{"a":1,"a":2}]}', /重复的键 "a"/],
  ];
  for (const [original, expected, path = mcp] of cases) {
    for (const edit of [jsonFind, jsonAdd, jsonRemove]) {
      assert.throws(() => edit(original, path, 'pigeon', jsonValue), expected);
    }
  }
});

const table = ['mcp_servers', 'pigeon'];
const tomlValues = { command: '/x/"pigeon"\\mcp', args: ['--client', 'codex', '#[]\t'], limit: -1.5, enabled: false };
const tomlFixtures = [
  ['新文件', null],
  ['空文件', ''],
  ['只有空白', '\r\n\t\r\n'],
  ['标题注释', '# config\n'],
  ['有其他表', '[mcp_servers.other]\ncommand = "other"\n'],
  ['CRLF 和末尾原有空行', '[profiles]\r\nname = "fast"\r\n\r\n \t\r\n'],
  ['缺末尾换行', '[profiles]\nname = "fast"', '[profiles]\nname = "fast"\n'],
  ['缺末尾 CRLF', '# config\r\nmodel = "x"', '# config\r\nmodel = "x"\r\n'],
  ['只有空格且缺末尾换行', '  ', '  \n'],
  ['多行基本字符串和字面字符串里的假表头', [
    'basic = """',
    '[mcp_servers.pigeon]',
    'command = "不是真配置"',
    '"""',
    "literal = '''",
    '[mcp_servers.pigeon]',
    "'''",
    '',
  ].join('\n')],
  ['注释和普通引号内的三引号不会开启多行字符串', '# """\npath = \'"""\'\nquote = "\\""\n'],
];

for (const [label, original, expected = original] of tomlFixtures) {
  test('TOML 往返：' + label, () => {
    assert.deepEqual(tomlFind(original, table), { present: false, other: false, values: {} });
    assert.deepEqual(tomlRemove(original, table), { text: original, removed: false });
    const added = tomlAdd(original, table, tomlValues);
    assert.equal(added.createdFile, original === null);
    assert.equal(added.replaced, false);
    assert.deepEqual(tomlFind(added.text, table), { present: true, other: false, values: tomlValues });
    assert.deepEqual(tomlRemove(added.text, table, { dropEmptyFile: added.createdFile }),
      { text: expected, removed: true });
  });
}

test('TOML 重加只补参数，保留表头、工具限制、超时、子表和注释', () => {
  const before = '[profiles]\r\nname = "fast"\r\n \t\r\n';
  const header = '  [ mcp_servers . "pigeon" ] # 原表头\r\n';
  const body = "command = '/local/pigeon-mcp'   # 入口\r\n" +
    '"args" = [\r\n  \'--client\', # 注释\r\n  "cod\\u0065x", # 身份\r\n]  # 参数\r\n' +
    'disabled_tools = ["pigeon_send"]\r\ntool_timeout_sec = 240\r\n' +
    'limit = +1_000\r\nnumber = 0x20\r\nenabled = true\r\nstamp = 2026-12-04\r\n' +
    '\r\n[mcp_servers.pigeon.env]\r\nKEEP = "old"\r\n';
  const after = '# 下一张表的注释\r\n  # 还有一行\r\n[mcp_servers.other]\r\ncommand = "other"\r\n';
  const original = before + header + body + '\r\n' + after;
  assert.deepEqual(tomlFind(original, table), {
    present: true, other: false, values: {
      command: entry.command, args: ['--client', 'codex'], limit: 1000, number: 32, enabled: true,
      disabled_tools: ['pigeon_send'], tool_timeout_sec: 240,
    },
  });
  const result = tomlAdd(original, table, entry);
  assert.deepEqual(result, {
    text: original.replace('"cod\\u0065x",', '"cod\\u0065x", "--place", "config",'),
    createdFile: false, replaced: true,
  });
  assert.deepEqual(tomlFind(result.text, table).values, { ...tomlFind(original, table).values, ...entry });
  assert.equal(tomlAdd(result.text, table, entry).text, result.text);
  assert.deepEqual(tomlRemove(result.text, table), tomlRemove(original, table));
  assert.deepEqual(tomlRemove(original, table), {
    text: '[profiles]\r\nname = "fast"\r\n' + after,
    removed: true,
  });
});

test('JSONC 和 TOML 都不自动接管同名项，不清除禁用状态或额外参数', () => {
  const legacy = { command: entry.command, args: ['--client', 'codex'] };
  for (const [fields, error = /同名项配置不匹配/] of [
    [{ enabled: false }, /已禁用/], [{ disabled: true }, /已禁用/], [{ disabled: 'false' }, /已禁用/],
    [{ command: '/other/pigeon-mcp' }], [{ url: 'https://example.invalid' }], [{ serverUrl: '' }],
    [{ type: 'http' }], [{ args: ['--client', 'cursor'] }], [{ args: ['--client', 'codex', '--probe'] }],
    [{ args: ['--client', 'codex', '--place', 'other'] }], [{ args: [] }], [{ args: '--client codex' }],
  ]) {
    const current = { ...legacy, ...fields };
    const json = JSON.stringify({ mcpServers: { pigeon: current } });
    const toml = tomlAdd(null, table, current).text;
    assert.throws(() => jsonAdd(json, mcp, 'pigeon', entry), error);
    assert.throws(() => tomlAdd(toml, table, entry), error);
  }
  for (const v of [false, null, [], '不是对象']) {
    assert.throws(() => jsonAdd(JSON.stringify({ mcpServers: { pigeon: v } }), mcp, 'pigeon', entry), /不是对象/);
  }
});

test('TOML 重加拒绝重复键、无法判断的开关、冲突的点号键和残留子表', () => {
  const head = '[mcp_servers.pigeon]\ncommand = "/local/pigeon-mcp"\nargs = ["--client", "codex"]\n';
  for (const tail of [
    '"comm\\u0061nd" = "/local/pigeon-mcp"', 'args = ["--client", "codex"]',
    'enabled = false\nenabled = true', 'disabled = { value = true }', 'enabled =',
    'args.other = "x"', '[mcp_servers.pigeon.args]\nother = "x"', '[mcp_servers.pigeon',
  ]) {
    const text = head + tail;
    assert.equal(tomlFind(text, table).other, true);
    assert.throws(() => tomlAdd(text, table, entry), /请手动修改/);
    assert.throws(() => tomlRemove(text, table), /请手动修改/);
  }
  assert.throws(() => tomlAdd('[mcp_servers.pigeon.env]\nKEEP = "x"', table, entry), /请手动修改/);
});

test('TOML 重加不改分散的子表、内联配置和末行换行，已就绪时逐字不动', () => {
  const before = '[mcp_servers.pigeon.env]\nargs = "别动"\n[other]\nx = 1\n' +
    '[mcp_servers.pigeon]\ncommand="/local/pigeon-mcp"\ncustom={timeout=5}\ndisabled=false\n';
  const old = before + "args = [ '--client', 'codex' ]   # 末行";
  const result = tomlAdd(old, table, entry);
  assert.equal(result.text, old.replace("'codex'", "'codex', \"--place\", \"config\""));
  const ready = before + 'args = ["--place", "config", "--client", "codex"]';
  assert.equal(tomlAdd(ready, table, entry).text, ready);
});

test('TOML 删除分开的子表，只移除目标表路径下的节', () => {
  const unrelated = '# 保留这个注释\n[mcp_servers.pigeon_alt]\ncommand = "alt"\n';
  const child = '[mcp_servers.pigeon.env]\nname = "x"\n';
  const original = '[mcp_servers.pigeon]\ncommand = "old"\n\n' + unrelated + '\n' + child;
  assert.deepEqual(tomlRemove(original, table), { text: unrelated, removed: true });
  assert.deepEqual(tomlRemove(child, table, { dropEmptyFile: true }), { text: null, removed: true });
  assert.deepEqual(tomlFind(child, table), { present: false, other: false, values: {} });
});

test('TOML 支持转义键名、末行表头、多行字符串和原型同名的键', () => {
  const names = ['mcp servers', '鸽."'];
  const values = { '\\键': '\x7f', ['__proto__']: -0, enabled: true };
  const added = tomlAdd(null, names, values);
  assert.match(added.text, /^\["mcp servers"\."鸽\.\\""\]\n/);
  assert.deepEqual(tomlFind(added.text, names), { present: true, other: false, values });
  const header = '[ mcp_servers . "pige\\U0000006Fn" ]';
  assert.equal(tomlFind(header, table).present, true);
  assert.throws(() => tomlAdd(header, table, entry), /同名项配置不匹配/);
  const original = '[mcp_servers.pigeon]\ncommand = """\n  a\\\n  b"""\nargs = [\'#\', """c"""]\n';
  assert.deepEqual(tomlFind(original, table).values, { command: '  ab', args: ['#', 'c'] });
});

test('TOML 能识别但拒绝改写行内表、点号键和同名数组表', () => {
  for (const original of [
    '[mcp_servers]\npigeon = { command = "x" }\n',
    'mcp_servers . "pigeon" . command = "x"\n',
    "[mcp_servers]\n'pigeon'.command = 'x'\n",
    'mcp_servers = { pigeon = { command = "x" } }\n',
    '[[mcp_servers.pigeon]]\ncommand = "x"\n',
    '[[mcp_servers]]\nname = "x"\n',
  ]) {
    assert.deepEqual(tomlFind(original, table), { present: false, other: true, values: {} });
    assert.throws(() => tomlAdd(original, table, tomlValues), /请手动修改/);
    assert.throws(() => tomlRemove(original, table), /请手动修改/);
  }
});

test('TOML 不在未结束的多行值后面追加表', () => {
  for (const text of ['description = """\n', "description = '''\n", 'args = [\n']) {
    assert.throws(() => tomlAdd(text, table, tomlValues), /未结束.*没有动它/);
    assert.throws(() => tomlRemove(text, table), /未结束.*没有动它/);
  }
});

test('JSONC 多行文件里的空容器展开成多行，短数组写成一行', () => {
  const r = jsonAdd('{\n  "mcpServers": {}\n}\n', mcp, 'pigeon', { command: '/a/pigeon-mcp', args: ['--client', 'cursor', '--place', 'config'] });
  assert.equal(r.text, '{\n  "mcpServers": {\n    "pigeon": {\n      "command": "/a/pigeon-mcp",\n      "args": ["--client", "cursor", "--place", "config"]\n    }\n  }\n}\n');
});

test('只换一项里的一个字符串（默认目录迁走时改入口路径用）：JSON 里别的键、注释、缩进、别的项都不动', () => {
  const text = `{
  // 我的注释
  "theme": "dark",
  "mcpServers": {
    "mine": { "command": "/old/pigeon-mcp" }, /* 别人的，写着一样的路径 */
    "pigeon": {
      "args": ["--client", "cursor"],   // 参数
      "command"  :  "/old/pigeon-mcp",
      "env": { "command": "/old/pigeon-mcp" }
    },
  }
}
`;
  const r = jsonSetString(text, mcp, 'pigeon', 'command', '/new dir/"q"/pigeon-mcp');
  assert.equal(r.changed, true);
  assert.equal(r.text, text.replace('"command"  :  "/old/pigeon-mcp"', '"command"  :  "/new dir/\\"q\\"/pigeon-mcp"'));
  assert.equal(jsonFind(r.text, mcp, 'pigeon').value.command, '/new dir/"q"/pigeon-mcp');
  assert.equal(jsonFind(r.text, mcp, 'mine').value.command, '/old/pigeon-mcp');
  assert.equal(jsonFind(r.text, mcp, 'pigeon').value.env.command, '/old/pigeon-mcp', '嵌在里面的同名键不动');
  // 值本来就是它、没有这一项、这个键不是字符串、空文件：原样返回
  assert.deepEqual(jsonSetString(text, mcp, 'pigeon', 'command', '/old/pigeon-mcp'), { text, changed: false });
  assert.deepEqual(jsonSetString(text, mcp, 'nobody', 'command', '/x'), { text, changed: false });
  assert.deepEqual(jsonSetString(text, mcp, 'pigeon', 'args', '/x'), { text, changed: false });
  assert.deepEqual(jsonSetString(text, mcp, 'pigeon', 'missing', '/x'), { text, changed: false });
  assert.deepEqual(jsonSetString('', mcp, 'pigeon', 'command', '/x'), { text: '', changed: false });
  // 嵌套的容器（mcp.servers）一样
  const n = '{"mcp":{"servers":{"pigeon":{"command":"a"}}}}';
  assert.equal(jsonSetString(n, nested, 'pigeon', 'command', 'b').text, '{"mcp":{"servers":{"pigeon":{"command":"b"}}}}');
});

test('只换 TOML 表里的一个字符串：表里别的键、子表、行尾注释、别的表都不动', () => {
  const text = `# 顶上的注释
model = "x"

[mcp_servers.pigeon]
command   =   '/old/pigeon-mcp'   # 入口
args = ["--client", "codex"]
startup_timeout_sec = 20

[mcp_servers.pigeon.env]
command = "/old/pigeon-mcp"

[mcp_servers.other]
command = "/old/pigeon-mcp"
`;
  const keys = ['mcp_servers', 'pigeon'];
  const r = tomlSetString(text, keys, 'command', '/new dir/pigeon-mcp');
  assert.equal(r.changed, true);
  assert.equal(r.text, text.replace("command   =   '/old/pigeon-mcp'   # 入口", 'command   =   "/new dir/pigeon-mcp"   # 入口'));
  assert.equal(tomlFind(r.text, keys).values.command, '/new dir/pigeon-mcp');
  assert.deepEqual(tomlFind(r.text, keys).values.args, ['--client', 'codex']);
  assert.equal(tomlFind(r.text, ['mcp_servers', 'other']).values.command, '/old/pigeon-mcp');
  assert.ok(r.text.includes('[mcp_servers.pigeon.env]\ncommand = "/old/pigeon-mcp"'), '子表留着，里面的同名键不动');
  assert.deepEqual(tomlSetString(text, keys, 'command', '/old/pigeon-mcp'), { text, changed: false });
  assert.deepEqual(tomlSetString(text, keys, 'args', '/x'), { text, changed: false });
  assert.deepEqual(tomlSetString(text, keys, 'nope', '/x'), { text, changed: false });
  assert.deepEqual(tomlSetString(text, ['mcp_servers', 'nobody'], 'command', '/x'), { text, changed: false });
  // 最后一行没有换行、CRLF 换行也照原样
  assert.equal(tomlSetString('[mcp_servers.pigeon]\ncommand = "a"', keys, 'command', 'b').text, '[mcp_servers.pigeon]\ncommand = "b"');
  assert.equal(tomlSetString('[mcp_servers.pigeon]\r\ncommand = "a"\r\nargs = []\r\n', keys, 'command', 'b').text, '[mcp_servers.pigeon]\r\ncommand = "b"\r\nargs = []\r\n');
  // 不是用这张表写的 pigeon：不碰
  assert.throws(() => tomlSetString('[mcp_servers]\npigeon = { command = "a" }\n', keys, 'command', 'b'));
});

test('Codex 的 hooks.json：找出、只换指着某个脚本的那几条 command，别人的 hook 和格式不动', () => {
  const text = `{
  "note": "我自己的",
  "hooks": {
    "Stop": [
      { "hooks": [ { "type": "command", "command": "/usr/local/bin/mine --flag /old/codex-hook.sh.bak" } ] },
      { "hooks": [ { "type": "command", "command": "\\"/old/codex-hook.sh\\"" } ] }
    ],
    "SessionStart": [ { "matcher": "*", "hooks": [ { "command": "\\"/old/codex-hook.sh\\"", "type": "command" } ] } ]
  },
  "other": { "command": "\\"/old/codex-hook.sh\\"" }
}
`;
  assert.deepEqual(jsonFindHookCommands(text, '/old/codex-hook.sh"'), ['"/old/codex-hook.sh"', '"/old/codex-hook.sh"']);
  assert.deepEqual(jsonFindHookCommands(text, '/nowhere/codex-hook.sh'), []);
  assert.deepEqual(jsonFindHookCommands('', '/old/codex-hook.sh'), []);
  assert.deepEqual(jsonFindHookCommands('{"hooks":[]}', '/old/codex-hook.sh'), []);
  const r = jsonUpdateHookCommands(text, '/old/codex-hook.sh"', '/new dir/codex-hook.sh"');
  assert.equal(r.changed, true);
  assert.equal(r.count, 2);
  assert.equal(r.text, text
    .replace('{ "type": "command", "command": "\\"/old/codex-hook.sh\\"" }', '{ "type": "command", "command": "\\"/new dir/codex-hook.sh\\"" }')
    .replace('{ "command": "\\"/old/codex-hook.sh\\"", "type": "command" }', '{ "command": "\\"/new dir/codex-hook.sh\\"", "type": "command" }'));
  assert.equal(JSON.parse(r.text).other.command, '"/old/codex-hook.sh"', 'hooks 以外的地方不动');
  assert.deepEqual(jsonUpdateHookCommands(text, '/nowhere.sh', '/x.sh'), { text, changed: false, count: 0 });
  assert.deepEqual(jsonUpdateHookCommands(text, '/a.sh', '/a.sh'), { text, changed: false, count: 0 });
});
