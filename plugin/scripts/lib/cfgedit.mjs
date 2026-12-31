// 由 core/src/lib/cfgedit.mts 生成，请勿直接修改。
// 只计算配置文本的改动，读写文件由调用方负责。
import { t } from './i18n.mjs';
const lineEnding = text => text?.match(/\r\n|\r|\n/)?.[0] ?? '\n';
const splice = (text, start, end, value = '') => text.slice(0, start) + value + text.slice(end);
const blankJson = (text) => text === null || /^\uFEFF?[ \t\r\n]*$/.test(text);
// 报错给人看（接入页、pigeon agents）：跟着界面语言走
const notObject = where => new Error(where ? t('cli.agents.cfg.notObject', { where }) : t('cli.agents.cfg.rootNotObject'));
// 成员同时记下正文、逗号和前导空白的位置，注释不算前导空白。
function parseJson(text) {
    const objects = [];
    let pos = 0;
    const fail = (detail, vars) => {
        const line = text.slice(0, pos).split(/\r\n|\r|\n/).length;
        throw new Error(t('cli.agents.cfg.jsonAt', { line, detail: t(`cli.agents.cfg.json.${detail}`, vars) }));
    };
    const whitespace = /[ \t\r\n]*/y;
    const primitive = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
    function trivia() {
        let lineComment = false;
        for (;;) {
            const start = pos;
            whitespace.lastIndex = pos;
            pos += whitespace.exec(text)[0].length;
            if (text.startsWith('//', pos)) {
                while (pos < text.length && text[pos] !== '\r' && text[pos] !== '\n')
                    pos++;
                lineComment = true;
            }
            else if (text.startsWith('/*', pos)) {
                const end = text.indexOf('*/', pos + 2);
                if (end < 0)
                    fail('unclosedComment');
                pos = end + 2;
                lineComment = false;
            }
            else {
                return { start, lineComment };
            }
        }
    }
    function string() {
        const start = pos++;
        while (pos < text.length) {
            const char = text[pos++];
            if (char === '\\')
                pos++;
            if (char === '"') {
                try {
                    return JSON.parse(text.slice(start, pos));
                }
                catch {
                    fail('badString');
                }
            }
        }
        fail('unclosedString');
    }
    function value() {
        const start = pos;
        if (text[pos] === '{')
            return list(start, true);
        if (text[pos] === '[')
            return list(start, false);
        if (text[pos] === '"')
            return { start, value: string(), end: pos };
        primitive.lastIndex = pos;
        const match = primitive.exec(text);
        if (!match)
            fail('noValue');
        pos = primitive.lastIndex;
        return { start, end: pos, value: JSON.parse(match[0]) };
    }
    function list(start, object) {
        const close = object ? '}' : ']';
        const entries = object ? new Map() : [];
        const node = { start, entries };
        if (object)
            objects.push(node);
        pos++;
        let leading = trivia();
        while (text[pos] !== close) {
            let member;
            if (object) {
                const keyStart = pos;
                if (text[pos] !== '"')
                    fail('noKey');
                const key = string();
                if (entries.has(key))
                    fail('dupKey', { key: JSON.stringify(key) });
                const keyEnd = pos;
                trivia();
                const colon = pos;
                if (text[pos++] !== ':')
                    fail('noColon');
                trivia();
                member = { leading, keyStart, keyEnd, colon, node: value() };
                entries.set(key, member);
            }
            else {
                entries.push(value());
            }
            leading = trivia();
            if (text[pos] === close)
                break;
            if (text[pos] !== ',')
                fail('noComma', { close });
            if (member)
                member.comma = pos;
            pos++;
            leading = trivia();
        }
        node.end = ++pos;
        if (object) {
            node.tail = leading;
            node.members = [...entries.values()];
            node.value = Object.fromEntries([...entries].map(([key, member]) => [key, member.node.value]));
        }
        else {
            node.value = entries.map(entry => entry.value);
        }
        return node;
    }
    if (text[0] === '\uFEFF')
        pos++;
    trivia();
    const root = value();
    trivia();
    if (pos < text.length)
        fail('trailing');
    if (!root.members)
        throw notObject('');
    return { root, objects };
}
function jsonLocation(text, path) {
    let parsed;
    try {
        parsed = parseJson(text);
    }
    catch (error) {
        if (error instanceof RangeError)
            throw new Error(t('cli.agents.cfg.tooDeep'));
        throw error;
    }
    const parents = [parsed.root];
    for (const part of path) {
        const member = parents.at(-1).entries.get(part);
        if (!member)
            break;
        if (!member.node.members)
            throw notObject(path.slice(0, parents.length).join('.'));
        parents.push(member.node);
    }
    return { ...parsed, parents, container: parents.length > path.length ? parents.at(-1) : undefined };
}
function jsonIndent(text, pos) {
    const start = Math.max(text.lastIndexOf('\n', pos - 1), text.lastIndexOf('\r', pos - 1)) + 1;
    return text.slice(start, pos).match(/^[ \t]*/)[0];
}
const hasOwnLine = (text, pos, indent) => ['\n', '\r'].includes(text[pos - indent.length - 1]);
function jsonStyle(text, objects) {
    let unit = '';
    for (const object of objects) {
        const base = jsonIndent(text, object.start);
        for (const { keyStart } of object.members) {
            const indent = jsonIndent(text, keyStart);
            const extra = indent.slice(base.length);
            if (!hasOwnLine(text, keyStart, indent) || !indent.startsWith(base))
                continue;
            if (extra && /^ +$|^\t+$/.test(extra) && (!unit || extra.length < unit.length))
                unit = extra;
        }
    }
    return { eol: lineEnding(text), unit: unit || '  ' };
}
// 只有字符串、数字的短数组写成一行（"args": ["--client", "codex"]），和手写的配置一个样子
const collapseArrays = text => text.replace(/\[(?:\n[ \t]*(?:"(?:[^"\\\n]|\\.)*"|-?\d[\d.eE+-]*|true|false|null),?)+\n[ \t]*\]/g, arr => { const one = '[' + arr.slice(1, -1).split('\n').map(x => x.trim()).filter(Boolean).join(' ') + ']'; return one.length <= 72 ? one : arr; });
function jsonStringify(value, unit) {
    try {
        const result = unit ? collapseArrays(JSON.stringify(value, null, unit)) : JSON.stringify(value, null, unit);
        if (result !== undefined)
            return result;
    }
    catch {
        // 不把配置值放进错误信息。
    }
    throw new Error(t('cli.agents.cfg.notJson'));
}
function jsonRendered(value, { eol, unit }, indent) {
    return jsonStringify(value, indent === undefined ? '' : unit).replaceAll('\n', eol + (indent ?? ''));
}
function jsonBranch(keys, value, style, indent) {
    if (!keys.length)
        return jsonRendered(value, style, indent);
    const [key, ...rest] = keys;
    const pretty = indent !== undefined;
    const inner = pretty ? indent + style.unit : undefined;
    const child = jsonBranch(rest, value, style, inner);
    return '{' + (pretty ? style.eol + inner : '') + JSON.stringify(key) +
        (pretty ? ': ' : ':') + child + (pretty ? style.eol + indent : '') + '}';
}
export function jsonFind(text, containerPath, name) {
    const member = blankJson(text) ? undefined : jsonLocation(text, containerPath).container?.entries.get(name);
    return { present: !!member, value: member?.node.value };
}
// 只换一项里某个字符串的值（比如 pigeon 那一项的 command），这一项别的键、注释、缩进、顺序都不动。
// 没有这一项、这个键不是字符串、或者值本来就是它：原样返回，changed 是 false
export function jsonSetString(text, containerPath, name, key, value) {
    if (blankJson(text))
        return { text, changed: false };
    const entry = jsonLocation(text, containerPath).container?.entries.get(name)?.node;
    const member = entry?.members ? entry.entries.get(key) : undefined;
    if (!member || typeof member.node.value !== 'string' || member.node.value === value)
        return { text, changed: false };
    return { text: splice(text, member.node.start, member.node.end, JSON.stringify(value)), changed: true };
}
// Codex 的 hooks.json（{ hooks: { 事件: [ { hooks: [ { command } ] } ] } }）里每一条 command 字符串的位置
function hookCommandNodes(text) {
    if (blankJson(text))
        return [];
    const events = parseJson(text).root.entries.get('hooks')?.node;
    if (!events?.members)
        return [];
    const out = [];
    for (const ev of events.members) {
        for (const group of Array.isArray(ev.node.entries) ? ev.node.entries : []) {
            const hooks = group?.members ? group.entries.get('hooks')?.node.entries : undefined;
            for (const h of Array.isArray(hooks) ? hooks : []) {
                const cmd = h?.members ? h.entries.get('command')?.node : undefined;
                if (cmd && typeof cmd.value === 'string')
                    out.push(cmd);
            }
        }
    }
    return out;
}
// 命令里带着这个脚本路径的 hook 有哪几条
export function jsonFindHookCommands(text, scriptPath) {
    if (!scriptPath)
        return [];
    return hookCommandNodes(text).filter(n => n.value.includes(scriptPath)).map(n => n.value);
}
// 只把 hooks.json 里指向旧脚本的 command 换成新脚本的路径，别的 hook、注释、缩进、键的顺序都不动
export function jsonUpdateHookCommands(text, oldScript, newScript) {
    if (!oldScript || !newScript || oldScript === newScript)
        return { text, changed: false, count: 0 };
    const nodes = hookCommandNodes(text).filter(n => n.value.includes(oldScript));
    let out = text;
    for (const n of nodes.sort((x, y) => y.start - x.start))
        out = splice(out, n.start, n.end, JSON.stringify(n.value.replaceAll(oldScript, newScript)));
    return { text: out, changed: out !== text, count: nodes.length };
}
// 更新已有入口只补旧版缺的 --place。预览与写入之间文件可能变过，按本次读到的
// 原文再核对一遍。路径迁移走单独的 SetString，不能靠重新添加接管同名项。
function needsPlace(current, wanted) {
    const invalid = () => new Error(t('cli.agents.list.invalid'));
    if (!wanted?.command || current.command !== wanted.command || Object.hasOwn(current, 'url') ||
        Object.hasOwn(current, 'serverUrl') || (current.type !== undefined && current.type !== 'stdio'))
        throw invalid();
    if ((current.enabled !== undefined && current.enabled !== true) ||
        (current.disabled !== undefined && current.disabled !== false))
        throw new Error(t('cli.agents.list.disabled'));
    const args = current.args, next = wanted.args;
    if (process.platform === 'win32' && next?.length === 5 && next[1] === '--client' && next[3] === '--place') {
        if (Array.isArray(args) && args.length === 5 && args.every((s, i) => s === next[i]))
            return false;
        throw invalid();
    }
    if (!Array.isArray(args) || !Array.isArray(next) || next.length !== 4 ||
        next[0] !== '--client' || next[2] !== '--place' || !next.every(s => typeof s === 'string' && s))
        throw invalid();
    if (args.length === 2 && args[0] === '--client' && args[1] === next[1])
        return true;
    // 两对参数的顺序不影响身份，不为排序或格式变化写入台账。
    if (args.length === 4 && (args.every((s, i) => s === next[i]) ||
        args.every((s, i) => s === next[(i + 2) % 4])))
        return false;
    throw invalid();
}
export function jsonAdd(text, containerPath, name, value) {
    // 没有文件或只有空白：写一份最小的。原来的空白文件由调用方从备份里还原（移除时 dropEmptyFile 返回 null）
    if (blankJson(text)) {
        const eol = lineEnding(text);
        const result = jsonBranch([...containerPath, name], value, { eol, unit: '  ' }, '');
        const bom = text?.startsWith('\uFEFF') ? '\uFEFF' : '';
        return { text: bom + result + eol, createdFile: true, createdContainer: true, createdLevels: containerPath.length, replaced: false };
    }
    const { objects, parents, container, root } = jsonLocation(text, containerPath);
    const style = jsonStyle(text, objects);
    const member = container?.entries.get(name);
    if (member) {
        const entry = member.node;
        if (!entry.members)
            throw notObject([...containerPath, name].join('.'));
        if (needsPlace(entry.value, value)) {
            // 插在最后一个参数的引号后面，原来的尾逗号、行尾注释仍然有效。
            const end = entry.entries.get('args').node.entries.at(-1).end;
            text = splice(text, end, end, ', "--place", ' + JSON.stringify(value.args[3]));
        }
        if (value.type === 'stdio' && !entry.entries.has('type')) {
            text = jsonAdd(text, [...containerPath, name], 'type', value.type).text;
        }
        return {
            text,
            createdFile: false, createdContainer: false, replaced: true,
        };
    }
    const object = parents.at(-1);
    const missing = containerPath.slice(parents.length - 1);
    const [key, ...rest] = [...missing, name];
    const last = object.members.at(-1);
    // 多行文件里的空容器 {}（Cursor 默认的 "mcpServers": {}）：展开成多行再加，移除时再收回 {}
    const expandEmpty = !last && object !== root && object.end - object.start === 2 && /[\r\n]/.test(text.slice(root.start, root.end));
    const multiline = expandEmpty || /[\r\n]/.test(text.slice(object.start, object.end));
    const lastIndent = last ? jsonIndent(text, last.keyStart) : '';
    const indent = multiline
        ? (last && hasOwnLine(text, last.keyStart, lastIndent) ? lastIndent : jsonIndent(text, object.start) + style.unit)
        : undefined;
    const start = last ? object.tail.start : object.start + 1;
    const afterLineComment = last && object.tail.lineComment;
    const eol = afterLineComment ? text.slice(start).match(/^(?:\r\n|\r|\n)/)[0] : style.eol;
    const prefix = indent !== undefined ? eol + indent : last ? ' ' : '';
    const trailing = last?.comma !== undefined;
    const rendered = jsonBranch(rest, value, style, indent);
    const addition = prefix + JSON.stringify(key) + ': ' + rendered + (trailing ? ',' : '') + (expandEmpty ? style.eol + jsonIndent(text, object.start) : '');
    let result = splice(text, start, start, addition);
    if (last && !trailing)
        result = splice(result, last.node.end, last.node.end, ',');
    return {
        text: result,
        createdFile: false, createdContainer: !container, createdLevels: missing.length, replaced: false,
    };
}
function removeJsonMember(text, object, member, keep = '') {
    // 优先删成员自己的逗号，只有末项没有逗号时才删前一项的。
    if (member.comma !== undefined)
        text = splice(text, member.comma, member.comma + 1);
    let start = member.leading.start;
    if (member.leading.lineComment) {
        const eol = text.slice(start).match(/^(?:\r\n|\r|\n)/)[0];
        if (!(keep + text.slice(member.node.end)).startsWith(eol))
            start += eol.length;
    }
    text = splice(text, start, member.node.end, keep);
    if (member.comma !== undefined)
        return text;
    const previous = object.members[object.members.indexOf(member) - 1];
    return previous ? splice(text, previous.comma, previous.comma + 1) : text;
}
function removeJsonContainer(text, parent, member) {
    const before = text.slice(member.keyEnd, member.colon) + text.slice(member.colon + 1, member.node.start);
    const inside = text.slice(member.node.start + 1, member.node.end - 1);
    // 容器里剩下的注释挪到同一位置的父对象里。
    const keep = (/\/[/*]/.test(before) ? before : '') + (/\/[/*]/.test(inside) ? inside : '');
    return removeJsonMember(text, parent, member, keep);
}
// dropEmptyContainer：true 是去掉后空了的每一层容器都去掉；数字是只去掉最里面几层（jsonAdd 返回的 createdLevels）
export function jsonRemove(text, containerPath, name, { dropEmptyContainer = false, dropEmptyFile = false } = {}) {
    if (blankJson(text))
        return { text, removed: false };
    let location = jsonLocation(text, containerPath);
    const member = location.container?.entries.get(name);
    if (!member)
        return { text, removed: false };
    text = removeJsonMember(text, location.container, member);
    if (location.container.members.length === 1) {
        // 去掉后容器空了、里面只剩换行和空白：收回成 {}（加的时候是从 {} 展开的）
        const c = jsonLocation(text, containerPath).container;
        const inner = text.slice(c.start + 1, c.end - 1);
        if (c !== undefined && /[\r\n]/.test(inner) && !inner.trim())
            text = splice(text, c.start + 1, c.end - 1);
    }
    const levels = dropEmptyContainer === true ? containerPath.length : Math.max(0, Math.min(containerPath.length, Number(dropEmptyContainer) || 0));
    if (levels && location.container.members.length === 1) {
        for (let depth = containerPath.length - 1; depth >= containerPath.length - levels; depth--) {
            location = jsonLocation(text, containerPath);
            const parent = location.parents[depth];
            const empty = parent.entries.get(containerPath[depth]);
            if (!empty || empty.node.members.length)
                break;
            text = removeJsonContainer(text, parent, empty);
        }
    }
    if (dropEmptyFile && (blankJson(text) || !jsonLocation(text, []).root.members.length))
        text = null;
    return { text, removed: true };
}
const tomlInvalid = () => new Error(t('cli.agents.cfg.tomlInvalid'));
const tomlLineEnd = (text, start) => {
    const end = text.indexOf('\n', start);
    return end < 0 ? text.length : end + 1;
};
function tomlString(text, start, allowMultiline = true) {
    const quote = text[start];
    const multiline = allowMultiline && text.startsWith(quote.repeat(3), start);
    const width = multiline ? 3 : 1;
    let end = start + width;
    while (end < text.length) {
        const char = text[end++];
        if (char === '\\' && quote === '"') {
            if (!multiline && /[\r\n]/.test(text[end] ?? ''))
                break;
            end++;
        }
        else if (char === quote) {
            if (!multiline)
                return { start, end, width, quote };
            if (text.startsWith(quote.repeat(2), end)) {
                end += 2;
                while (text[end] === quote)
                    end++;
                return { start, end, width, quote };
            }
        }
        else if (!multiline && (char === '\n' || char === '\r')) {
            break;
        }
    }
    throw tomlInvalid();
}
const tomlEscapes = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
function decodeTomlString(text, { start, end, width, quote }) {
    let value = text.slice(start + width, end - width);
    if (width === 3)
        value = value.replace(/^\r?\n/, '').replaceAll('\r\n', '\n');
    if (quote === "'")
        return value;
    let valid = true;
    value = value.replace(/\\(?:[ \t]*\n[ \t\n]*|u[\da-fA-F]{4}|U[\da-fA-F]{8}|[btnfr"\\])?/g, escape => {
        const char = escape[1];
        if (char === 'u' || char === 'U') {
            const code = Number.parseInt(escape.slice(2), 16);
            if (code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff))
                return String.fromCodePoint(code);
        }
        else if (Object.hasOwn(tomlEscapes, char)) {
            return tomlEscapes[char];
        }
        else if (width === 3 && escape.includes('\n')) {
            return '';
        }
        valid = false;
        return '';
    });
    return valid ? value : undefined;
}
function readDotted(text) {
    const keys = [];
    let rest = text.trimStart();
    for (;;) {
        if (rest[0] === '"' || rest[0] === "'") {
            const token = tomlString(rest, 0, false);
            const key = decodeTomlString(rest, token);
            if (key === undefined)
                return null;
            keys.push(key);
            rest = rest.slice(token.end).trimStart();
        }
        else {
            const key = rest.match(/^[A-Za-z0-9_-]+/)?.[0];
            if (!key)
                return null;
            keys.push(key);
            rest = rest.slice(key.length).trimStart();
        }
        if (rest[0] !== '.')
            return { keys, rest };
        rest = rest.slice(1).trimStart();
    }
}
function tomlTable(line) {
    const array = line.startsWith('[[');
    const close = array ? ']]' : ']';
    const dotted = readDotted(line.slice(close.length));
    if (!dotted?.rest.startsWith(close) || !/^\s*(?:#.*)?$/.test(dotted.rest.slice(close.length).trimEnd()))
        return null;
    return { keys: dotted.keys, array };
}
// 读完一个值的边界。数组里的注释、字符串里的括号和跨行值都不当成表头。
function tomlValueEnd(text, start) {
    const closing = [];
    for (let pos = start; pos < text.length; pos++) {
        switch (text[pos]) {
            case '"':
            case "'":
                pos = tomlString(text, pos).end - 1;
                break;
            case '[':
                closing.push(']');
                break;
            case '{':
                closing.push('}');
                break;
            case ']':
            case '}':
                if (closing.pop() !== text[pos])
                    throw tomlInvalid();
                break;
            case '#':
                if (!closing.length)
                    return pos;
                pos = tomlLineEnd(text, pos) - 1;
                break;
            case '\n':
                if (!closing.length)
                    return pos;
                break;
        }
    }
    if (closing.length)
        throw tomlInvalid();
    return text.length;
}
function tomlStringArray(text, span) {
    const values = [];
    let pos = 1;
    function skipTrivia() {
        while (pos < text.length) {
            if (text[pos] === '#')
                pos = tomlLineEnd(text, pos);
            else if (/[ \t\r\n]/.test(text[pos]))
                pos++;
            else
                break;
        }
    }
    skipTrivia();
    while (text[pos] !== ']') {
        if (text[pos] !== '"' && text[pos] !== "'")
            return undefined;
        const token = tomlString(text, pos);
        const value = decodeTomlString(text, token);
        if (value === undefined)
            return undefined;
        values.push(value);
        pos = token.end;
        span.lastItemEnd = span.start + pos;
        skipTrivia();
        if (text[pos] !== ',')
            break;
        pos++;
        skipTrivia();
    }
    return pos === text.length - 1 && text[pos] === ']' ? values : undefined;
}
function tomlSimpleValue(text, span) {
    if (text[0] === '[')
        return tomlStringArray(text, span);
    if (text[0] === '"' || text[0] === "'") {
        const token = tomlString(text, 0);
        return token.end === text.length ? decodeTomlString(text, token) : undefined;
    }
    if (text === 'true' || text === 'false')
        return text === 'true';
    if (/^[+-]?inf$/.test(text))
        return text[0] === '-' ? -Infinity : Infinity;
    if (/^[+-]?nan$/.test(text))
        return NaN;
    if (/^[+-]?(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?$/.test(text) ||
        /^0(?:x[\da-fA-F](?:_?[\da-fA-F])*|o[0-7](?:_?[0-7])*|b[01](?:_?[01])*)$/.test(text)) {
        return Number(text.replaceAll('_', ''));
    }
    return undefined;
}
const startsWithKeys = (path, prefix) => prefix.length <= path.length && prefix.every((key, i) => key === path[i]);
const entryKeys = new Set(['command', 'args', 'enabled', 'disabled', 'type', 'url', 'serverUrl']);
function scanToml(text, keys) {
    const headers = [];
    const values = new Map();
    const spans = new Map();
    let section = { keys: [] };
    let table;
    let leadingComments;
    let other = false;
    for (let start = 0; start < text.length;) {
        let end = tomlLineEnd(text, start);
        const line = text.slice(start, end).trim();
        const header = line[0] === '[' ? tomlTable(line) : null;
        if (header) {
            const target = startsWithKeys(header.keys, keys);
            const exact = target && header.keys.length === keys.length;
            section = { ...header, start, end, leadingComments: leadingComments ?? start, target };
            headers.push(section);
            if (header.array && startsWithKeys(keys, header.keys))
                other = true;
            if (target && !exact && entryKeys.has(header.keys[keys.length]))
                other = true;
            if (exact && !header.array) {
                if (table)
                    other = true;
                else
                    table = section;
            }
        }
        else if (line.startsWith('#')) {
            leadingComments ??= start;
            start = end;
            continue;
        }
        else if (line) {
            const dotted = readDotted(line);
            if (dotted?.rest.startsWith('=')) {
                const valueStart = start + text.slice(start, end).indexOf(line) + line.length - dotted.rest.length + 1;
                const valueEnd = tomlValueEnd(text, valueStart);
                end = valueEnd === text.length ? valueEnd : tomlLineEnd(text, valueEnd);
                if (section.target) {
                    const key = dotted.keys[0];
                    if (section === table && dotted.keys.length === 1) {
                        const raw = text.slice(valueStart, valueEnd);
                        const span = { start: valueEnd - raw.trimStart().length, end: valueStart + raw.trimEnd().length };
                        const value = tomlSimpleValue(raw.trim(), span);
                        // 不能把读不懂的 enabled、args 等当成缺省值，重复键也不能只认最后一个。
                        if (spans.has(key) || (value === undefined && entryKeys.has(key)))
                            other = true;
                        spans.set(key, span);
                        if (value !== undefined)
                            values.set(key, value);
                    }
                    else if (section === table && entryKeys.has(key)) {
                        other = true;
                    }
                }
                else {
                    const path = [...section.keys, ...dotted.keys];
                    if (startsWithKeys(path, keys) || startsWithKeys(keys, path))
                        other = true;
                }
            }
            else
                other = true;
        }
        leadingComments = undefined;
        start = end;
    }
    return { table, other, values: Object.fromEntries(values), headers, spans };
}
export function tomlFind(text, keys) {
    const { table, other, values } = scanToml(text ?? '', keys);
    return { present: !!table, other, values };
}
// 只换这张表里某个字符串键的值（比如 [mcp_servers.pigeon] 的 command），表里别的键、子表、注释都不动
export function tomlSetString(text, keys, key, value) {
    const original = text ?? '';
    const { table, values, spans } = editableToml(original, keys);
    const span = table ? spans.get(key) : undefined;
    if (!span || typeof values[key] !== 'string' || values[key] === value)
        return { text, changed: false };
    return { text: splice(original, span.start, span.end, tomlQuoted(value)), changed: true };
}
function editableToml(text, keys) {
    const result = scanToml(text, keys);
    if (result.other) {
        throw new Error(t('cli.agents.cfg.tomlOther'));
    }
    return result;
}
function tomlQuoted(value) {
    if (/[\uD800-\uDFFF]/u.test(value))
        throw new Error(t('cli.agents.cfg.tomlBadChar'));
    return JSON.stringify(value).replaceAll('\x7f', '\\u007F');
}
const tomlKey = key => /^[A-Za-z0-9_-]+$/.test(key) ? key : tomlQuoted(key);
function renderTomlValue(value) {
    if (typeof value === 'string')
        return tomlQuoted(value);
    if (typeof value === 'boolean')
        return String(value);
    if (typeof value === 'number') {
        if (Number.isNaN(value))
            return 'nan';
        if (!Number.isFinite(value))
            return value < 0 ? '-inf' : 'inf';
        if (Object.is(value, -0))
            return '-0.0';
        const number = String(value);
        return /^[+-]?\d+$/.test(number) && !Number.isSafeInteger(value) ? number + '.0' : number;
    }
    if (Array.isArray(value) && [...value].every(item => typeof item === 'string')) {
        return '[' + value.map(tomlQuoted).join(', ') + ']';
    }
    throw new Error(t('cli.agents.cfg.tomlBadValue'));
}
function previousTomlBlank(text, start) {
    if (!start)
        return start;
    const previous = start > 1 ? text.lastIndexOf('\n', start - 2) + 1 : 0;
    return /^[ \t]*\r?\n$/.test(text.slice(previous, start)) ? previous : start;
}
function tomlRanges(headers, length) {
    const ranges = [];
    for (let i = 0; i < headers.length; i++) {
        if (!headers[i].target)
            continue;
        const start = headers[i].start;
        while (headers[i]?.target)
            i++;
        ranges.push({ start, end: headers[i]?.leadingComments ?? length });
    }
    return ranges.reverse();
}
export function tomlAdd(text, keys, values) {
    const original = text ?? '';
    const { table, headers, values: current, spans } = editableToml(original, keys);
    if (table) {
        let result = original;
        if (needsPlace(current, values)) {
            const end = spans.get('args').lastItemEnd;
            result = splice(original, end, end, ', "--place", ' + tomlQuoted(values.args[3]));
        }
        return { text: result, createdFile: false, replaced: true };
    }
    // 只有子表也已经占用了这个名字，不能把它的环境变量接到新命令上。
    if (headers.some(h => h.target))
        throw new Error(t('cli.agents.cfg.tomlOther'));
    const eol = original.match(/\r?\n/)?.[0] ?? '\n';
    const body = Object.entries(values).map(([key, value]) => tomlKey(key) + ' = ' + renderTomlValue(value) + eol).join('');
    const separator = original ? (original.endsWith('\n') ? eol : eol + eol) : '';
    const header = '[' + keys.map(tomlKey).join('.') + ']' + eol;
    return { text: original + separator + header + body, createdFile: text === null, replaced: false };
}
export function tomlRemove(text, keys, { dropEmptyFile = false } = {}) {
    const { headers } = editableToml(text ?? '', keys);
    const ranges = tomlRanges(headers, text?.length ?? 0);
    let result = text;
    for (const { start, end } of ranges)
        result = splice(result, previousTomlBlank(text, start), end);
    if (dropEmptyFile && ranges.length && !result.trim())
        result = null;
    return { text: result, removed: ranges.length > 0 };
}
