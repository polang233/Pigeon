// Claude hook 与 MCP 共用规则匹配，分别给出各自可用的入口。
import { disabledAgent, leadsFromSettings } from './common.mjs';
import { claudeCodeEnabled } from './claude.mjs';
import { acpEnabled, isAcp } from './acp-agents.mjs';
import { familyOf } from './catalog.mjs';
import { receiverId, viaAgyCli } from './handoff.mjs';
import { snoozeOf, snoozeDetail, snoozeName } from './snooze.mjs';
import { stayLocal } from './smart-rank.mjs';
import type { DispatchRule, RawLead, RawSettings } from './common.mjs';
import type { Snooze } from './snooze.mjs';

export type RuleOptions = {
  raw?: RawSettings; self?: string; alive?: string[] | null; quota?: Record<string, number | undefined>;
  low?: number; includeSelf?: boolean;
};
export type RuleHit = { r: DispatchRule & { to: string }; i: number; fallback: boolean; self: boolean;
  rest?: Snooze & { key: string }; none?: boolean };

export { stayLocal };

// 与 Swift Dispatch 和另一份 JS 实现共用 dispatch-cases.json。
const IMAGE_INTENT = '@image';
const imageRule: (rule: DispatchRule) => boolean = rule => ['seed-image', 'pigeon-image'].includes(rule.id!);
const PREVIOUS_IMAGE_KEYWORDS = "生图 生圖 改图 改圖 抠图 摳圖 生成图片 生成圖片 绘制插画 繪製插畫 制作图标 製作圖示 \"generate an image\" \"create a logo\" \"edit this image\"";
const OLD_SEED_IMAGE = "画图 画一张 画个 图片 插画 插图 配图 头图 图标 头像 海报 壁纸 封面 贴图 素材 像素图 抠图 去背景 logo icon image illustration sprite";
const OLD_ASSISTANT_IMAGE = "生图 生圖 生成图片 生成圖片 生成一张图 生成一張圖 画一张 畫一張 配图 配圖 插画 插畫 illustration wallpaper \"generate an image\" \"generate images\" \"create an image\" \"draw a picture\" \"make an image\"";
function imageRuleKeywords(rule: DispatchRule) {
  if (rule && imageRule(rule) && rule.kw === PREVIOUS_IMAGE_KEYWORDS) return IMAGE_INTENT;
  if (!rule || rule.to !== 'codex@local' || rule.fb !== '' || rule.ask !== false ||
      typeof rule.on !== 'boolean' || rule.mode !== 'must' ||
      Object.keys(rule).some(k => !['id', 'when', 'kw', 'to', 'fb', 'ask', 'on', 'mode'].includes(k))) return rule?.kw;
  if ((rule.id === 'seed-image' && rule.when === "生图、改图（插画、图标、头图、像素图、抠图）" && [OLD_SEED_IMAGE, OLD_SEED_IMAGE.replace('画图 画一张 画个', '画')].includes(rule.kw!)) ||
      (rule.id === 'pigeon-image' && rule.when === "生成图片或插画" && rule.kw === OLD_ASSISTANT_IMAGE && rule.on)) return IMAGE_INTENT;
  return rule.kw;
}

// 与插件、Swift 共用图片分派用例。只在命令句里匹配动作与图片对象。
const ZH_ACTIONS = '重新生成 重绘 重繪 重画 重畫 绘制 繪製 绘製 繪制 生成 制作 製作 设计 設計 修改 编辑 編輯 替换 替換 更换 更換 裁剪 画 畫 做 出 换 換'.split(' ');
const ZH_OBJECTS = '场景背景 場景背景 背景图 背景圖 像素图 像素圖 像素画 像素畫 插画 插畫 插图 插圖 配图 配圖 图片 圖片 图像 圖像 图标 圖標 圖示 头像 頭像 海报 海報 横幅 橫幅 壁纸 壁紙 封面 贴图 貼圖 头图 頭圖 立绘 立繪 照片 背景 图 圖'.split(' ');
const ZH_SOFTWARE = '上传 上傳 下载 下載 列表 接口 介面 组件 組件 元件 按钮 按鈕 字段 欄位 功能 样式 樣式 路径 路徑 文件名 檔名 加载 載入 处理器 處理器 开关 開關 模块 模組 渲染器 配置 管理器 预览器 預覽器 接入 流程 文案 教程 文件 檔案 清单 清單'.split(' ');
const EN_ACTIONS = 'generate create draw design make produce edit retouch crop redesign replace paint render'.split(' ');
const EN_OBJECTS = 'image picture logo icon illustration sprite poster wallpaper banner portrait background drawing avatar cover thumbnail favicon'.split(' ');
const EN_SOFTWARE = 'upload download list loader button form handler component field style path api pipeline tests file-name filename previewer renderer setting settings config gallery export cache'.split(' ');
const ZH_REQUEST = /^(?:请帮我|請幫我|麻烦你|麻煩你|我想让你|我想讓你|我需要你|请你|請你|帮我|幫我|给我|給我|替我|现在开始|現在開始|麻烦|麻煩|请|請|现在|現在|开始|開始|重新|再|先|直接)\s*/;
const AGENT = /^(?:用|交给|交給|让|讓)\s*(?:(?:codex|claude(?: code)?|antigravity|agy|minimax|cursor|deepseek|dsh)\b|反重力)\s*/;
const TITLE = /^(?:任务|任務|要求|目标|目標|task|request)(?:\s*:\s*|\s+)/;
const NON_IMAGE = /流程[图圖]|(?<![a-z0-9_])er\s*[图圖]|架[构構][图圖]|路[线線][图圖]|思[维維][导導][图圖]|[计計][划畫][图圖]|(?:mermaid|graphviz|plantuml|svg|css)\b/;
const EDIT_ZH = /^\s*(?:(?:的\s*)?(?:背景(?:颜色|顏色)?|色调|色調|颜色|顏色|亮度|尺寸|比例|对比度|對比度|饱和度|飽和度|透明度)\s*)?(?:改成|修成|換成|换成|更换|更換|替换|替換|换一|換一|去[掉除]|[抠摳][图圖]|裁剪|调色|調色|修[图圖])/;
const DIRECT_ZH = /^(?:生[图圖]|改[图圖]|[抠摳][图圖]|去背景|去背|配[图圖])(?:\s*$|\s*:|\s*(?:一下|一[张張幅]|用|要|风格|風格|尺寸|参考|參考))/;
const ZH_ASSET = new RegExp(ZH_OBJECTS.join('|') + '|\\b(?:logos?|icons?|pictures?|images?)\\b');
const EN_ASSET = new RegExp('\\b(?:' + EN_OBJECTS.join('|') + ')s?\\b');
const CONTEXT_ZH = new RegExp('^[给給为為].{1,18}?(?=(?:' + ZH_ACTIONS.join('|') + '|配[图圖]))');

function assetIn(text: string) {
  return ZH_ASSET.exec(text.slice(0, 38));
}
function softwareObject(tail: string, words: string[]) {
  const next = tail.replace(/^\s*(?:的\s*)?/, '');
  return words.some(word => next.startsWith(word));
}
function imageInChinese(text: string) {
  text = text.replace(CONTEXT_ZH, '');
  if (DIRECT_ZH.test(text)) return true;
  const action = ZH_ACTIONS.find(word => text.startsWith(word));
  if (action) {
    const subject = text.slice(action.length).trim();
    const asset = assetIn(subject);
    if (asset) {
      const tail = subject.slice(asset.index + asset[0].length);
      if (softwareObject(tail, ZH_SOFTWARE) || softwareObject(tail, EN_SOFTWARE)) return false;
      if (!/^[图圖]$/.test(asset[0]) || /^\s*(?:$|用|要|作[为為]|格式|尺寸|png\b)/.test(tail)) return true;
    }
    return /^[画畫]|^[绘繪][制製]/.test(action) && /^(?:[一两兩几幾]|\d+)[只隻朵匹条條棵座艘]\S/.test(subject)
      && !ZH_SOFTWARE.some(word => subject.includes(word));
  }
  const target = text.replace(/^(?:把|将|將|这[张張]|這[张張])\s*/, '');
  const asset = assetIn(target);
  if (!asset || asset.index > 0 && target === text) return false;
  const tail = target.slice(asset.index + asset[0].length);
  return !softwareObject(tail, ZH_SOFTWARE) && EDIT_ZH.test(tail.slice(0, 24));
}
function imageInEnglish(text: string) {
  const request = text.replace(/^(?:(?:please|can you|could you|help me|i need you to)\s+)+/, '');
  const action = EN_ACTIONS.find(word => request.startsWith(word + ' '));
  if (!action) return false;
  const subject = request.slice(action.length).trim().replace(/^(?:me|us)\s+/, '');
  const asset = EN_ASSET.exec(subject.slice(0, 76));
  if (!asset) return false;
  const prefix = subject.slice(0, asset.index).trim();
  if (prefix && !/^(?:a|an|the|this|these|some|one|two|three|four|five|six|seven|eight|nine|ten|\d+)(?:\s+(?!(?:on|about|for|in|of|with)\s)[a-z-]+){0,4}$/.test(prefix)) return false;
  const tail = subject.slice(asset.index + asset[0].length);
  return !softwareObject(tail, EN_SOFTWARE) && !/^[-.][a-z0-9]/.test(tail);
}

export const wantsImage: (text: unknown) => boolean = text => String(text || '').normalize('NFKC').toLowerCase().split(/[，。；！？,;!?\n]+/).some(part => {
  let s = part.trim().replace(/^[\s"'“”‘’「」『』#>*-]+|[\s"'“”‘’「」『』]+$/g, '').replace(TITLE, '');
  for (let i = 0; i < 5; i++) s = s.replace(ZH_REQUEST, '').replace(AGENT, '');
  return !!s && !NON_IMAGE.test(s) && (imageInChinese(s) || imageInEnglish(s));
});

export const kwList: (kw: unknown) => string[] = kw => String(kw || '').split('"').flatMap((x, i, parts) =>
  i % 2 && i < parts.length - 1 ? [x] : x.split(/[\s,，、;；]+/)).map(s => s.trim().toLowerCase()).filter(Boolean);
export const hitsRule = (rule: DispatchRule, text: unknown) => {
  const t = String(text || '').toLowerCase();
  const kw = imageRuleKeywords(rule);
  return kwList(kw).some(word => word === IMAGE_INTENT && imageRule(rule) ? wantsImage(t) : t.includes(word));
};

export function leadKeysOf(raw?: RawSettings | null) {
  return [...new Set(leadsFromSettings(raw).filter(l => l.agent !== 'claude' || !l.place || l.place === 'plugin').map(leadKeyOf))];
}
export const leadKeyOf: (lead?: RawLead | null) => string = lead => !lead?.agent || lead.kind === 'you' ? '' : `${lead.agent}@${lead.loft || 'local'}`;

const split: (key: string) => string[] = key => String(key).split('@');
export function targetName(key: string, names: Record<string, string | undefined> = {}) {
  const [a, d] = split(key);
  const where = d === 'local' ? '本机' : (names[d] || d);
  return `${where}的 ${familyOf(a)?.name || a}`;
}

// 与 Dispatch.suggest 一样，先排除失效目标，再按额度和备用目标判断。缓存不能授权。
export function ruleHits(rules: DispatchRule[] | undefined, text: unknown, { raw = {}, self = '', alive = null, quota, low, includeSelf = false }: RuleOptions = {}) {
  function available(key?: string): key is string {
    if (!key) return false;
    if (key === self) return true;
    const [a, d] = split(key);
    const family = familyOf(a);
    if (!d || !family || family.receive === 'none' || disabledAgent(raw, a, d)) return false;
    if (d !== 'local' && a !== 'codex') return false;
    if (a === 'claude' && (!claudeCodeEnabled(raw) || !Array.isArray(alive))) return false;
    if (isAcp(a) && !acpEnabled(raw, a)) return false;
    if (a === 'minimax' && !raw.agents?.minimax?.added) return false;
    return Array.isArray(alive) ? alive.includes(key) : !isAcp(a) && a !== 'minimax';
  }
  // 暂时停用中的不接新活；指挥自己做不是派活，不算
  const resting: (key?: string) => (Snooze | null) = key => (key && key !== self && snoozeOf(raw, split(key)[0])) || null;
  const hits: RuleHit[] = [];
  for (const [i, rule] of (Array.isArray(rules) ? rules : []).entries()) {
    if (!rule || rule.on === false || !hitsRule(rule, text) || !available(rule.to)) continue;
    const left = quota?.[rule.to];
    const rest = resting(rule.to), weak = !!rest || (Number.isFinite(left) && left! < (low ?? raw.quota?.low ?? 20));
    const fallback = weak && available(rule.fb) && !resting(rule.fb);
    // 停用中又没有备用：照样算命中，由指挥自己做或另选，不往下找别的规则
    const to = fallback ? rule.fb! : rule.to, none = !!rest && !fallback;
    if (includeSelf || to !== self) hits.push({ r: fallback ? { ...rule, to } : rule as RuleHit['r'], i, fallback, self: to === self, ...(rest ? { rest: { key: rule.to, ...rest }, none } : {}) });
  }
  return hits;
}

// 首条优先。多件事同轮提出时，最多再提醒一个不同的接收方。
export function matchingRules(raw: RawSettings, cache: RuleOptions, text: string, self: string) {
  if (stayLocal(text)) return [];
  const seen = new Set();
  const hits: RuleHit[] = ruleHits(raw.dispatch?.rules, text, { raw, self, includeSelf: true,
    alive: cache.alive, quota: cache.quota, low: cache.low });
  const picked = [];
  for (const h of hits) {
    if (seen.has(h.r.to)) continue;
    seen.add(h.r.to);
    picked.push(h);
    if (h.none || picked.length === 2 || (h.self && h.r.mode === 'must')) break;
  }
  return picked;
}

export function howTo(key: string, { mcp = false, image = false, raw = {} }: { mcp?: boolean; image?: boolean; raw?: RawSettings } = {}) {
  const [a, d] = split(key);
  if (d !== 'local') return mcp ? `pigeon_lofts 查项目，pigeon_new 用 loft=${d} 和 project，续聊用 pigeon_send。` : '用 pigeon:pigeon-post 查远程项目或对话。';
  if (!mcp && a === 'codex') return '新任务用 pigeon:codex-delegation，续聊用 pigeon:pigeon-post。'
    + (image ? '要成图时不要自己写脚本逐像素画，用户指定 SVG、CSS 等除外。' : '');
  const dest = receiverId(a);
  const route = mcp ? `pigeon_new agent=${dest}。` : `用 pigeon:pigeon-post（pigeon new --agent ${dest}）。`;
  if (isAcp(a)) return route + 'ACP 仅本机一轮，给 cwd，不指定模型或沙箱。';
  if (a === 'claude') return route + (mcp ? '不给 cwd 只收文字；给 cwd 默认只读，改文件传 sandbox=workspace-write 由用户确认。' : '不给 --cwd 只收文字；给 --cwd 默认只读，改文件加 --sandbox workspace-write 由用户确认。');
  if (a === 'minimax') return route + '仅单次文本，不能读文件或用工具。';
  if (a === 'deepseek') return route + (mcp ? '只读复审用 sandbox=read-only。' : '只读复审加 --sandbox read-only。');
  if (a === 'antigravity') return route + (viaAgyCli(raw) ? 'agy 用 cwd 指向素材目录。' : '应用需打开，给文件绝对路径。');
  return route;
}

export function hitLine({ r, i, fallback, self, rest, none }: RuleHit, { raw = {}, text = '', mcp = false }: { raw?: RawSettings; text?: string; mcp?: boolean } = {}) {
  const label = String(r.when || r.kw).replace(/\s+/g, ' ').slice(0, 60);
  const paused = rest && `${snoozeName(split(rest.key)[0])} 暂时停用中，${snoozeDetail(rest)}`;
  if (none) return `Pigeon 规则 ${i + 1}「${label}」：${paused}。没有可用的备用，你自己做或另选一家，不要派给它。`;
  const who = self ? '自己做' : '交给' + targetName(r.to, raw.devices?.names);
  const action = r.mode === 'must' ? `请${who}，用户明确指示优先` : `建议${who}，由你判断`;
  const ask = !self && (r.ask || (!r.to.endsWith('@local') && raw.post?.confirmRemote !== false));
  return `Pigeon 规则 ${i + 1}「${label}」${fallback ? (rest ? `（${paused}，改派）` : '（额度低，改派）') : ''}：${action}。`
    + (ask ? '先等用户确认。' : '')
    + (self ? '' : howTo(r.to, { mcp, raw, image: r.id === 'seed-image' || r.id === 'pigeon-image' || wantsImage(text) }));
}
