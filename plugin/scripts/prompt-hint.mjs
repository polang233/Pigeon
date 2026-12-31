#!/usr/bin/env node
// 由 core/src/prompt-hint.mts 生成，请勿直接修改。
// UserPromptSubmit 只提醒当前任务。Claude 的 skill 可单独查规则或接收方，无需 MCP 或联网。
import fs from 'node:fs';
import path from 'node:path';
import { matchingRules, hitLine, leadKeysOf, wantsImage, stayLocal } from './lib/hint.mjs';
import { smartDispatch, smartHint, wantsHelper } from './lib/smart-dispatch.mjs';
import { handoff } from './lib/handoff.mjs';
import { canonId } from './lib/catalog.mjs';
import { snoozeOf, snoozeDetail } from './lib/snooze.mjs';
import { pigeonDir, readJson, readSettingsFile, dispatchPermission, disabledAgent } from './lib/common.mjs';
const raw = readSettingsFile().raw || {};
const self = 'claude@local';
const leads = leadKeysOf(raw).includes(self);
const dispatch = () => readJson(path.join(pigeonDir(), 'dispatch.json'), {}) || {};
function hint(prompt) {
    // 长日志不触发关键词，也不把缓存里的整篇规则带进来。
    if (!prompt.trim() || stayLocal(prompt))
        return '';
    // 长文只检查开头的明确指令，不在粘贴的正文里匹配规则。
    const long = prompt.length > 1200;
    if (long)
        prompt = prompt.slice(0, 180).split('\n')[0];
    if (dispatchPermission({ agent: 'claude' }, raw, { viaMcp: false, place: 'plugin' }) === 'no')
        return '';
    // 明确的传话请求优先，正文里的关键词不应把消息改派给另一家。
    const post = /(发|送|传|捎|带)(个|一?[条句张段])?(话|消息|纸条|信)|(告诉|转告|通知|问问|问一下).{0,24}(codex|那边|另一台|远程|那台|对话)|(让|叫|请|给).{0,6}(另一台|那台|远程)(电脑|机器|设备|windows|mac)/i.test(prompt);
    if (post)
        return 'Pigeon：确需传话时用 pigeon:pigeon-post。';
    const rest = snoozeOf(raw, 'codex');
    const namedCodex = /(让|交给|请|用|问|叫|找)\s*codex|\b(ask|use|to)\s+codex\b/i.test(prompt);
    const resting = rest && `Pigeon：Codex 暂时停用中（${snoozeDetail(rest)}）。请用户决定是否在 Pigeon 里点「这次照派」、恢复使用或另选一家。`;
    if (namedCodex && resting)
        return resting;
    if (long)
        return /^(?:请|请你|麻烦|帮我|请帮我)?(?:让|交给|请|用|问|叫|找)\s*codex/i.test(prompt)
            ? resting ? resting : 'Pigeon：按用户要求交给 Codex，用 pigeon:codex-delegation。' : '';
    const rules = raw.dispatch?.rules;
    if (leads && Array.isArray(rules) && rules.length) {
        const hits = matchingRules(raw, dispatch(), prompt, self);
        if (hits.length)
            return hits.filter(h => !h.self || h.r.mode === 'must' || h.fallback)
                .map(h => hitLine(h, { raw, text: prompt })).join('\n');
    }
    // 普通的话不附推荐，免得每轮都占上下文。只有要找别人做又没说是谁时，给一行首选
    if (!namedCodex && wantsHelper(prompt))
        return smartHint(smartDispatch(raw, dispatch(), prompt, self), true);
    if (disabledAgent(raw, 'codex'))
        return '';
    if (!resting && !raw.dispatch?.seeded && !rules?.length && raw.codex?.preferForImages !== false && wantsImage(prompt))
        return 'Pigeon：如需生图或改图，优先用 pigeon:codex-delegation。用户指定 SVG、CSS 等除外。';
    if (namedCodex)
        return 'Pigeon：交给 Codex 的新任务用 pigeon:codex-delegation，续聊用 pigeon:pigeon-post。';
    return '';
}
function main() {
    const [, , option, id] = process.argv;
    if (option === '--agent')
        return handoff(canonId(id), raw, process.argv[4]);
    if (option === '--rules') {
        if (!leads)
            return '';
        const d = dispatch();
        const mine = d.texts?.[self] ?? d.text;
        return typeof mine === 'string' ? mine.trim() : '';
    }
    let input;
    try {
        input = JSON.parse(fs.readFileSync(0, 'utf8'));
    }
    catch {
        return '';
    }
    return hint(typeof input?.prompt === 'string' ? input.prompt : '');
}
const output = main();
if (output)
    process.stdout.write(output + '\n');
