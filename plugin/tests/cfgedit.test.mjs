import test from 'node:test';
import assert from 'node:assert/strict';
import { jsonFind, jsonAdd, jsonRemove, tomlFind, tomlAdd, tomlRemove } from '../scripts/lib/cfgedit.mjs';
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

test('JSONC 用值的原文范围做替换，保留键、冒号和相邻注释', () => {
  const before = '{\r\n\t"mcpServers": {\r\n\t\t"a": 9,\r\n\t\t// 替换前\r\n\t\t"pige\\u006fn" /* 键 */ : /* 值 */ ';
  const after = ', // 替换后\r\n\t\t"b": "https://x",\r\n\t},\r\n\t"其他": { "顺序": true }\r\n}';
  const old = before + '{"command":"旧","args":["--x",],}' + after;
  const added = jsonAdd(old, mcp, 'pigeon', { command: '新' });
  assert.deepEqual(added, {
    text: before + '{\r\n\t\t\t"command": "新"\r\n\t\t}' + after,
    createdFile: false, createdContainer: false, replaced: true,
  });
  assert.deepEqual(jsonFind(added.text, mcp, 'pigeon'), { present: true, value: { command: '新' } });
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

test('TOML 原位替换带引号的表头下的正文和子表，保留下一张表的注释', () => {
  const before = '[profiles]\r\nname = "fast"\r\n \t\r\n';
  const header = '  [ mcp_servers . "pigeon" ] # 原表头\r\n';
  const body = 'command = "old"\r\n' +
    'args = [\r\n  \'literal\', # 注释\r\n  "line\\n",\r\n]\r\n' +
    'limit = +1_000\r\nnumber = 0x20\r\nenabled = true\r\nstamp = 2026-12-04\r\n' +
    '\r\n[mcp_servers.pigeon.env]\r\nKEEP = "old"\r\n';
  const after = '# 下一张表的注释\r\n  # 还有一行\r\n[mcp_servers.other]\r\ncommand = "other"\r\n';
  const original = before + header + body + '\r\n' + after;
  assert.deepEqual(tomlFind(original, table), {
    present: true, other: false, values: {
      command: 'old', args: ['literal', 'line\n'], limit: 1000, number: 32, enabled: true,
    },
  });
  const result = tomlAdd(original, table, tomlValues);
  assert.deepEqual(result, {
    text: before + header +
      'command = "/x/\\"pigeon\\"\\\\mcp"\r\nargs = ["--client", "codex", "#[]\\t"]\r\nlimit = -1.5\r\nenabled = false\r\n' +
      '\r\n' + after,
    createdFile: false, replaced: true,
  });
  assert.deepEqual(tomlFind(result.text, table), { present: true, other: false, values: tomlValues });
  assert.deepEqual(tomlRemove(original, table), {
    text: '[profiles]\r\nname = "fast"\r\n' + after,
    removed: true,
  });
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
  assert.equal(tomlAdd('[' + ' mcp_servers . "pige\\U0000006Fn" ]', table, { command: 'x' }).text,
    '[ mcp_servers . "pige\\U0000006Fn" ]\ncommand = "x"\n');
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
