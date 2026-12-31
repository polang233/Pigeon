export type TaskType = 'code' | 'review' | 'imageRead' | 'imageInput' | 'imageMake' | 'audio' | 'text' | 'general';
export type RankSettings = { codex?: { sandbox?: string }; agents?: {
  deepseek?: { sandbox?: string }; antigravity?: { mode?: string };
} };
export type Candidate = { agent: string; quota?: number | null; readOnly?: boolean; paused?: boolean };
export type DispatchRecord = {
  agent: string; at: number; types: TaskType[]; outcome: 'answered' | 'failed' | 'noReply';
  conversation?: string; accepted?: boolean; review?: { by?: string; accepted: boolean; updated: number } | null;
};
export type RankStats = { count: number; answered: number; failed: number; noReply: number; accepted: number; returned?: number };
export type Choice = { agent: string; quota: number | null; stats: RankStats; limited: boolean };
type Translate = (key: string, vars?: Record<string, unknown>) => string;

// 网页演示和插件共用排序用例，并检查两份源码一致。这里不读设置、文件或网络。
const DAY = 86400000;
const MIN_SAMPLES = 3;

// 分数描述 Pigeon 的接收入口能交付什么。分析模式只做评审、分析和文字任务。
const strengths: Record<string, Partial<Record<TaskType, number>>> = {
  codex:       { code: 36, review: 32, imageRead: 34, imageMake: 36, text: 24, general: 30 },
  deepseek:    { code: 32, review: 36, imageRead: 30, text: 24, general: 29 },
  antigravity: { code: 28, review: 27, text: 31, general: 28 },
  claude:      { text: 36 },
  minimax:     { text: 33 },
  gemini:      { text: 28 },
  copilot:     { text: 24 },
  opencode:    { text: 24 },
  cursor:      { text: 24 },
  cline:       { review: 26, text: 24, general: 22 },
  qwen:        { review: 26, text: 24, general: 22 },
  kilo:        { review: 26, text: 24, general: 22 },
  kimi:        { review: 26, text: 24, general: 22 },
  qoder:       { review: 26, text: 24, general: 22 },
  codebuddy:   { review: 26, text: 24, general: 22 },
  goose:       { review: 26, text: 24, general: 22 },
  vibe:        { review: 26, text: 24, general: 22 },
};

export function readOnlyReceiver(settings: RankSettings | null | undefined, agent: string) {
  return (agent === 'codex' && settings?.codex?.sandbox === 'read-only') ||
    (agent === 'deepseek' && settings?.agents?.deepseek?.sandbox === 'read-only') ||
    (agent === 'antigravity' && settings?.agents?.antigravity?.mode === 'plan') ||
    ['cline', 'qwen', 'kilo', 'kimi', 'qoder', 'codebuddy', 'goose', 'vibe'].includes(agent);
}

export const stayLocal: (text: string) => boolean = text => /(?:请|這次|这次|本次|你)?(?:不要|不用|禁止|别|別|不允许|不允許)(?:再|去|向外|继续|繼續)?(?:派活|派单|派單|转派|轉派|外派|委派|分派|分工|转交|轉交|调用其他|調用其他|调用其它|调用别的|交给其他|交給其他|交给别的)|(?:只由你|你自己)(?:来|來)?(?:完成|处理|處理|做)|\b(?:do not|don't|never)\s+(?:delegate|dispatch)\b/i.test(text);

export function taskTypes(prompt: unknown): TaskType[] {
  const text = String(prompt ?? '').slice(0, 4000);
  const types: TaskType[] = [];
  if (/音[频頻]|录音|錄音|配音|音乐|音樂|音效|\b(?:audio|podcast|voiceover|transcribe)\b/i.test(text)) types.push('audio');
  const image = /截图|截圖|照片|图片|圖片|图像|圖像|插画|插畫|配图|配圖|图标|圖標|海报|海報|\b(?:image|photo|screenshot|illustration|icon|poster|logo)s?\b/i;
  const imageFile = /\.(?:png|jpe?g|webp|gif|tiff?|heic)\b/i.test(text.replace(/https?:\/\/\S+/gi, ''));
  if (imageFile || image.test(text)) {
    if (/读图|讀圖|看图|看圖|识图|識圖|图里|圖裡|图片里|圖片裡|(?:看|读|讀|分析|检查|檢查|评估|評估|描述).{0,12}(?:图|圖|照片)|(?:截图|截圖|照片|图片|圖片).{0,12}(?:问题|問題|内容|內容|看起来|看起來)|\b(?:read|inspect|analy[sz]e|look at|describe|review|see)\b.{0,35}(?:image|photo|screenshot|illustration|\.png|\.jpe?g)/i.test(text)) {
      types.push(imageFile ? 'imageRead' : 'imageInput');
    }
    if (/生图|生圖|改图|改圖|抠图|摳圖|出图|出圖|(?:画|畫|生成|绘制|繪製|做|设计|設計|制作|製作).{0,12}(?:图|圖|海报|海報|照片|logo)|\b(?:draw|generate|create|render|edit|make)\b.{0,35}(?:image|photo|illustration|icon|logo|poster)/i.test(text)) types.push('imageMake');
    if (!types.some(type => type.startsWith('image'))) types.push(imageFile ? 'imageRead' : 'imageInput');
  } else if (/生图|生圖|改图|改圖|抠图|摳圖|出图|出圖|画.{0,4}图|畫.{0,4}圖/.test(text)) types.push('imageMake');

  const project = /代码|程式|編碼|仓库|倉庫|项目|專案|源码|源碼|函数|函式|接口|介面|测试|測試|脚本|腳本|编译|編譯|单测|單測|报错|報錯|回归|迴歸|工作树|工作樹|\b(?:code|coding|repo(?:sitory)?|function|patch|diff|bug|tests?|build|script|refactor|implementation|commit|PR|API|CSS|HTML|SQL)\b|\.(?:[cm]?[jt]sx?|py|swift|rs|java|go|css|html|json|sql)\b/i.test(text);
  if (/复审|複審|覆核|复核|審查|审查|代码评审|代碼評審|\b(?:review|audit)\b/i.test(text) && (project || !types.length)) types.push('review');
  if ((project && /修|改|补|補|写|寫|新增|实现|實現|开发|開發|重构|重構|调试|除錯|运行|運行|跑|执行|執行|\b(?:fix|edit|write|add|implement|debug|refactor|run|update|change)\b/i.test(text)) ||
      /修复|修復|重构|重構|除錯|\b(?:fix (?:a |the )?bug|refactor)\b/i.test(text)) types.push('code');
  if (types.length) return types;
  if (project) return ['general'];
  return /文案|润色|潤飾|翻译|翻譯|改写|改寫|摘要|总结|總結|规划|規劃|起名|整理|措辞|措辭|\b(?:copywriting|draft|summari[sz]e|translate|rewrite|outline|plan|brainstorm)\b/i.test(text)
    ? ['text'] : ['general'];
}

export function rankDispatch(text: string, candidates: Candidate[], records: DispatchRecord[], now: number, low = 20) {
  const types = taskTypes(text);
  const kind = types.join('+');
  const ranked: (Choice & { score: number })[] = [];
  const active = records.filter(row => Number.isFinite(row.at) && now - row.at >= 0 && now - row.at < 14 * DAY);
  const passed = active.filter(row => row.outcome === 'answered' && row.review?.accepted === true && row.conversation);
  for (const { agent, quota, readOnly, paused } of candidates) {
    if (paused || quota === 0 || (readOnly && types.includes('code'))) continue;
    const skills = types.map(type => strengths[agent]?.[type]);
    if (skills.some(score => !Number.isFinite(score))) continue;
    const recent = active.filter(row => row.agent === agent && row.types.join('+') === kind)
      .sort((a, b) => b.at - a.at).slice(0, 20);
    const stats: RankStats = { count: recent.length, answered: 0, failed: 0, noReply: 0, accepted: 0 };
    let returned = 0;
    for (const row of recent) {
      stats[row.outcome]++;
      if (row.outcome !== 'answered') continue;
      if ((row.review?.accepted ?? row.accepted) === true) stats.accepted++;
      // 返工回信可能换了任务类型，仍用同一接收对话的后续验收抵消退回。
      if (row.review?.by === 'lead' && row.review.accepted === false &&
          !(row.conversation && passed.some(next => next.agent === row.agent && next.conversation === row.conversation &&
            next.at >= row.at && next.review!.updated > row.review!.updated))) returned++;
    }
    if (returned) stats.returned = returned;
    const remaining = Number.isFinite(quota) && quota! >= 0 && quota! <= 100 ? Math.round(quota!) : null;
    const quotaScore = remaining === null ? 0 : (remaining - 50) * 0.32 - (remaining < low ? 12 : 0);
    const goodReplies = stats.answered - returned;
    const historyScore = (goodReplies + stats.accepted * 0.6 - returned * 0.5 - stats.failed - stats.noReply * 0.7) * 32 / (stats.count + MIN_SAMPLES);
    ranked.push({
      agent, quota: remaining, stats, limited: stats.count < MIN_SAMPLES,
      score: skills.reduce<number>((sum, score) => sum + score!, 0) / skills.length + quotaScore + historyScore,
    });
  }
  ranked.sort((a, b) => b.score - a.score || (a.agent < b.agent ? -1 : 1));
  return { types, choices: ranked.slice(0, 2).map(({ score, ...choice }) => choice) };
}

export function smartReason(t: Translate, types: TaskType[], choice: Choice) {
  const kind = types.map(type => t(`smart.type.${type}`)).join(t('common.listSep'));
  const quota = choice.quota === null ? t('smart.quotaUnknown') : t('smart.quota', { pct: choice.quota });
  const history = t(choice.limited ? 'smart.limited' : 'smart.history', choice.stats)
    + (choice.stats.returned ? t('common.listSep') + t('smart.returned', { n: choice.stats.returned }) : '');
  return t('smart.reason', { kind, quota, history });
}
