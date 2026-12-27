// 分派规则怎么判、指挥按需查询的完整预览。纯函数，不碰 DOM（测试见 test/route.test.mjs）。
// 规则是给指挥看的建议：从上到下找第一条命中的；交给的那家额度低于 st.LOW 时，按“额度不够时”那一栏改派。
// 交给的正好是指挥自己：这条的意思是“指挥自己做”，不派出去，也不问用户（提示里写成“你自己做”）。
import { agOf, dvOf, askOn, promptName, canTake, leadKeys, isLeadKey } from './names.js';
import { snoozeOf } from './snooze.js';
import { t } from '../i18n.js';

// 预置过的规则（现在 backend/adapt.js 的 seedRules 只写三条，其余是旧版写进设置的）在设置里存的是简体原文，按需生成的规则文本也使用原文。
// 显示时：规则还是预置那句话就按界面语言显示（rule.seed.*），用户改过的就照用户写的
export const SEED_WHEN = {
  'pigeon-image': '生成图片或插画',
  'seed-image': '生图、改图（插画、图标、头图、像素图、抠图）',
  'seed-audio-make': '做声音：音效、提示音、配乐、配音、语音（要能听成品）',
  'seed-audio': '听音频、分析音频：有几段、有没有爆音、听感怎么样',
  'seed-create': '创作内容、设计新东西：文案、故事、起名、新界面、新玩法这类要创想的活',
  'seed-review': '复审、复核：让另一个 agent 再看一遍改动，审查可以宽松些',
  'seed-quick': '简单、要快的小活',
  'seed-plan': '规划、统筹、拆解任务：定方案、排步骤、把大活拆成几件分给别人',
};
export const whenOf = r => (r && SEED_WHEN[r.id] && r.when === SEED_WHEN[r.id] ? t(r.id === 'pigeon-image' ? 'assistant.imageLabel' : `rule.${r.id}`) : r?.when || '');

// 双引号可保留短语里的空格。空白、顿号、逗号、分号分开其他关键词。与 Claude 插件和 Swift 试算保持一致。
export const kwList = kw => String(kw || '').split('"').flatMap((x, i, parts) =>
  i % 2 && i < parts.length - 1 ? [x] : x.split(/[\s,，、;；]+/)).map(s => s.trim().toLowerCase()).filter(Boolean);
export const kwRe = r => {
  const w = kwList(r.kw);
  return w.length ? new RegExp(w.map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i') : null;
};
// 与 Swift Dispatch 和另一份 JS 实现共用 dispatch-cases.json。
export const IMAGE_INTENT = '@image';
// 给人看的关键词：内部标记换成说明
export const kwLabel = kw => String(kw || '').split(IMAGE_INTENT).join(t('route.kwImage'));
const imageRule = rule => ['seed-image', 'pigeon-image'].includes(rule.id);
const PREVIOUS_IMAGE_KEYWORDS = "生图 生圖 改图 改圖 抠图 摳圖 生成图片 生成圖片 绘制插画 繪製插畫 制作图标 製作圖示 \"generate an image\" \"create a logo\" \"edit this image\"";
const OLD_SEED_IMAGE = "画图 画一张 画个 图片 插画 插图 配图 头图 图标 头像 海报 壁纸 封面 贴图 素材 像素图 抠图 去背景 logo icon image illustration sprite";
const OLD_ASSISTANT_IMAGE = "生图 生圖 生成图片 生成圖片 生成一张图 生成一張圖 画一张 畫一張 配图 配圖 插画 插畫 illustration wallpaper \"generate an image\" \"generate images\" \"create an image\" \"draw a picture\" \"make an image\"";
export function imageRuleKeywords(rule) {
  if (rule && imageRule(rule) && rule.kw === PREVIOUS_IMAGE_KEYWORDS) return IMAGE_INTENT;
  if (!rule || rule.to !== 'codex@local' || rule.fb !== '' || rule.ask !== false ||
      typeof rule.on !== 'boolean' || rule.mode !== 'must' ||
      Object.keys(rule).some(k => !['id', 'when', 'kw', 'to', 'fb', 'ask', 'on', 'mode'].includes(k))) return rule?.kw;
  if ((rule.id === 'seed-image' && rule.when === "生图、改图（插画、图标、头图、像素图、抠图）" && [OLD_SEED_IMAGE, OLD_SEED_IMAGE.replace('画图 画一张 画个', '画')].includes(rule.kw)) ||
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
const NON_IMAGE = /流程[图圖]|\ber\s*[图圖]|架[构構][图圖]|路[线線][图圖]|思[维維][导導][图圖]|[计計][划畫][图圖]|(?:mermaid|graphviz|plantuml|svg|css)\b/;
const EDIT_ZH = /^\s*(?:(?:的\s*)?(?:背景(?:颜色|顏色)?|色调|色調|颜色|顏色|亮度|尺寸|比例|对比度|對比度|饱和度|飽和度|透明度)\s*)?(?:改成|修成|換成|换成|更换|更換|替换|替換|换一|換一|去[掉除]|[抠摳][图圖]|裁剪|调色|調色|修[图圖])/;
const DIRECT_ZH = /^(?:生[图圖]|改[图圖]|[抠摳][图圖]|去背景|去背|配[图圖])(?:\s*$|\s*:|\s*(?:一下|一[张張幅]|用|要|风格|風格|尺寸|参考|參考))/;
const ZH_ASSET = new RegExp(ZH_OBJECTS.join('|') + '|\\b(?:logos?|icons?|pictures?|images?)\\b');
const EN_ASSET = new RegExp('\\b(?:' + EN_OBJECTS.join('|') + ')s?\\b');
const CONTEXT_ZH = new RegExp('^[给給为為].{1,18}?(?=(?:' + ZH_ACTIONS.join('|') + '|配[图圖]))');

function assetIn(text) {
  return ZH_ASSET.exec(text.slice(0, 38));
}
function softwareObject(tail, words) {
  const next = tail.replace(/^\s*(?:的\s*)?/, '');
  return words.some(word => next.startsWith(word));
}
function imageInChinese(text) {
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
function imageInEnglish(text) {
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

export const wantsImage = text => String(text || '').normalize('NFKC').toLowerCase().split(/[，。；！？,;!?\n]+/).some(part => {
  let s = part.trim().replace(/^[\s"'“”‘’「」『』#>*-]+|[\s"'“”‘’「」『』]+$/g, '').replace(TITLE, '');
  for (let i = 0; i < 5; i++) s = s.replace(ZH_REQUEST, '').replace(AGENT, '');
  return !!s && !NON_IMAGE.test(s) && (imageInChinese(s) || imageInEnglish(s));
});

export const qLeft = (st, k) => st.SUB[k]?.left;
export const lowQ = (st, k) => qLeft(st, k) != null && qLeft(st, k) < st.LOW;
// 现在能交给的对象：每台设备上开着、能接收的 agent
export const targets = st => Object.keys(st.DEV).flatMap(d => (st.CONN[d] || []).filter(canTake).map(c => `${c.a}@${d}`));
// 能把活交给它：设备还在，它开着、能接收
export const takes = (st, k) => !!k && !!st.DEV[dvOf(k)] && (st.CONN[dvOf(k)] || []).some(c => c.a === agOf(k) && canTake(c));
// 是不是发件人这个指挥自己：传 forLead 时只认 forLead 自己（且必须在指挥里）；没传时只有唯一指挥才算自己，多个指挥时不代为免确认
export const selfLead = (st, forLead = '') => {
  if (forLead) return isLeadKey(st, forLead) ? forLead : '';
  const ls = leadKeys(st);
  return ls.length === 1 ? ls[0] : '';
};
export const isSelf = (st, k, forLead = '') => {
  const me = selfLead(st, forLead);
  return !!k && !!me && k === me;
};
// 规则里交给的那家还算不算数：能接收的，或者就是发件人指挥自己（没传 forLead 时任一指挥也算可展示）。设备移除了、关了、不能接收又不是指挥，就不算
export const alive = (st, k, forLead = '') => {
  if (takes(st, k)) return true;
  if (forLead) return isSelf(st, k, forLead) && !!st.DEV[dvOf(k)];
  return isLeadKey(st, k) && !!st.DEV[dvOf(k)];
};

// 暂时停用中，新活不能给它。交给指挥自己的不算：自己做不是派活
export const resting = (st, k, forLead = '') => (!!k && !isSelf(st, k, forLead) && snoozeOf(st, agOf(k))) || null;
// 备用能不能顶上：还在、没停用
const spare = (st, r, forLead) => alive(st, r.fb, forLead) && !resting(st, r.fb, forLead);
// 这条规则现在走不走备用：停用中或额度不够，并且备用顶得上
export const usesFallback = (st, r, forLead = '') => (!!resting(st, r.to, forLead) || lowQ(st, r.to)) && spare(st, r, forLead);

// 一句任务走一遍规则，记下每一条是怎么判的：off 关着、miss 没命中、gone 交给的不在了、hit 命中、fb 命中但额度不够或暂时停用而改派、
// rest 命中但暂时停用又没有备用（到此为止，不往下找：由指挥自己做或另选，to 是空的）
export function routeOf(st, text, forLead = '') {
  const steps = [], body = String(text || '').toLowerCase();
  for (const r of st.RULES) {
    if (!r.on) { steps.push({ r, st: 'off' }); continue; }
    const words = imageRule(r) ? kwList(r.kw) : [];
    const hit = words.includes(IMAGE_INTENT)
      ? wantsImage(text) || words.some(word => word !== IMAGE_INTENT && body.includes(word))
      : kwRe(r)?.test(text);
    if (!hit) { steps.push({ r, st: 'miss' }); continue; }
    if (!alive(st, r.to, forLead)) { steps.push({ r, st: 'gone' }); continue; }
    const rest = resting(st, r.to, forLead);
    if (usesFallback(st, r, forLead)) { steps.push({ r, st: 'fb' }); return { r, to: r.fb, fb: true, rest, steps }; }
    if (rest) { steps.push({ r, st: 'rest' }); return { r, to: '', rest, steps }; }
    steps.push({ r, st: 'hit' });
    return { r, to: r.to, low: lowQ(st, r.to), steps };
  }
  return { r: null, steps };
}

// 发之前要不要问用户：规则写了问，或者交给别的电脑（不在本机）、并且协作的规矩里“跨设备发送前先问我”开着。
// 只在“发的人就是这个指挥自己、交给自己做”时才不问；目标恰好是另一个指挥时不能丢掉 ask
export const asks = (st, r, k, forLead = '') => !isSelf(st, k, forLead) && (!!r.ask || (dvOf(k) !== st.home && askOn(st, 'cross')));

// 契约里 POST /api/dispatch/suggest 的回答：{ rule, suggested, fb, ask }，给了 to 才有 kind（rule、quota、snooze、override、lead）。
// 命中的那家暂时停用中时带 snoozed；没有备用时 suggested 是空串。
// 应用那边跑同一份用例 tests/fixtures/dispatch-cases.json
// 停用中的那家没有备用、交给了别家，也算因为停用而改派；用户点了“这次照派”、还是交给它，算照规则
export const kindOf = (res, to) => !res.r ? 'lead'
  : res.rest ? (to === res.r.to ? 'rule' : !res.to || to === res.to ? 'snooze' : 'override')
  : res.to === to ? (res.fb ? 'quota' : 'rule') : 'override';
export function suggest(st, text, to, from = '') {
  const res = routeOf(st, text, from);
  const out = res.r ? { rule: res.r.id, suggested: res.to, fb: !!res.fb, ask: !!res.to && asks(st, res.r, res.to, from) } : { rule: '', suggested: '', fb: false, ask: false };
  if (res.rest) out.snoozed = res.r.to;
  if (to) {
    const kind = kindOf(res, to);
    out.kind = from === 'you' && kind === 'override' ? 'lead' : kind;
  }
  return out;
}

// 完整规则预览。普通对话不附带全文。
// 没有 agent 指挥时没有提示可写，返回 null；没有一条开着、能交出去的规则时返回空串（不往提示里写）。
// forLead 指定写给哪一个指挥（agent@设备）：多个指挥时每个指挥各自的“你自己做”不同
export function promptText(st, forLead = '') {
  const me = forLead || leadKeys(st)[0] || '';
  if (!me) return null;
  const selfOf = k => isSelf(st, k, me);
  const ok = k => alive(st, k, me);
  // 提示是写给这个指挥看的：交给它自己的写成“你自己做”
  const who = k => (selfOf(k) ? '你自己做' : promptName(st, k));
  const lines = st.RULES.filter(r => r.on && r.when && ok(r.to)).map(r => {
    const self = selfOf(r.to);
    let v = `- ${r.when} → ${self ? '你自己做，不用交出去' : promptName(st, r.to)}`;
    const rest = resting(st, r.to, me), fbOK = ok(r.fb) && !resting(st, r.fb, me);
    if (rest) v += `。它暂时停用中${rest.reason ? `（${rest.reason}）` : ''}，${fbOK ? `先${selfOf(r.fb) ? '你自己做' : `交给 ${who(r.fb)}`}` : '先你自己做，或者另选一家'}`;
    else if (lowQ(st, r.to)) v += fbOK ? `。${self ? '你' : '它'}的额度现在只剩 ${qLeft(st, r.to)}%，先${selfOf(r.fb) ? '你自己做' : `交给 ${who(r.fb)}`}` : `。${self ? '你' : '它'}的额度现在只剩 ${qLeft(st, r.to)}%`;
    else if (selfOf(r.fb)) v += '。它额度不够时你自己做';
    const target = rest ? (fbOK ? r.fb : '') : r.to;
    if (target && asks(st, r, target, me)) v += '。发之前要用户确认';
    if (r.must && target) v += rest ? '。照做：停用期间按上述备用处理，用户明确指示优先'
      : self ? '。照做：这类活你自己做，除非用户明确说要交出去' : '。照做：用户的话里出现这类活就交给它，除非用户明确说不要';
    return v;
  });
  if (!lines.length) return '';
  const ask = [];
  if (askOn(st, 'cross')) ask.push(`- 往别的电脑派活，Pigeon 会先问用户，${st.settings?.crossTimeoutSec ?? 90} 秒没人点就不发`);
  // 拆活和转派前问用户要等统一的 MCP，接上应用的第一版里还不会这样问，就不往提示里写
  if (st.mode !== 'live') {
    if (askOn(st, 'split')) ask.push('- 一次拆成 3 件以上同时派出时，Pigeon 会先问用户');
    if (askOn(st, 'relay')) ask.push('- 接活的 agent 再往下转派时，Pigeon 会先问用户');
  }
  const must = st.RULES.some(r => r.on && r.when && r.must && ok(r.to));
  return `派活建议（Pigeon 写进来的${must ? '。标了“照做”的要照做，其余只是建议，由你判断' : '，只是建议，最后由你判断'}）：\n${lines.join('\n')}\n- 其他的你自己做，或者自己决定交给谁${ask.length ? '\n' + ask.join('\n') : ''}\n派活时附一句理由；没照上面的建议做，也说明为什么。`;
}
// 每个指挥各自的提示原文：{ "claude@local": "…", "codex@local": "…" }
export const promptTexts = st => Object.fromEntries(leadKeys(st).map(k => [k, promptText(st, k) || '']));
