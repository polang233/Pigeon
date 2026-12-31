// 界面上的固定说法：agent 名字、状态、思考强度、任务状态和原因。不是示例数据，正式版也是这些。
// 纯数据，不碰 DOM。颜色只写 CSS 变量的名字，色值只在 app.css 里有一份。
// 给人看的名字写成 tk('键')，表用 lazy() 包着：读的时候才按当前语言取词（见 ../i18n.js），换了语言不用重建。
import { tk, lazy, t, has } from '../i18n.js';

// 能接进来的 agent，按这个顺序排（刘海的光带也是这个顺序）
export const AGENTS = ['claude', 'codex', 'cursor', 'dsh', 'antigravity'];
// 命令仅用于显示和演示，不随派活请求发送。
export const ACP_COMMANDS = { cursor: 'cursor-agent acp', gemini: 'gemini --acp', copilot: 'copilot --acp --stdio',
  opencode: 'opencode acp', cline: 'cline --acp', qwen: 'qwen --acp --approval-mode plan', kilo: 'kilo acp',
  kimi: 'kimi acp', qoder: 'qodercli --acp', codebuddy: 'codebuddy --acp', goose: 'goose acp', vibe: 'vibe-acp' };
// 只能接活、不能当指挥的几家，和插件 acp-agents.mjs 的名单一致（MiniMax 另算文本）
export const receiveOnly = a => ['minimax', 'opencode', 'goose', 'vibe'].includes(a);
export const isAcp = a => Object.hasOwn(ACP_COMMANDS, a);
// 名字和身份色。you 是你自己：指挥可以是你，你在 Pigeon 里派的活发件人也是你
export const AG = lazy({
  claude: { name: 'Claude Code', c: 'var(--claude)' },
  codex: { name: 'Codex', c: 'var(--codex)' },
  cursor: { name: 'Cursor', c: 'var(--cursor)' },
  dsh: { name: 'DeepSeek Harness', c: 'var(--dsh)' },
  antigravity: { name: 'Antigravity', c: 'var(--antigravity)' },
  unknown: { name: tk('agent.unknown'), c: 'var(--mut)' },
  you: { name: tk('agent.you'), c: 'var(--accent)' },
});
// 应用的名字（跳回对话时说“在 X 里打开”）和刘海里放得下的短名
export const APP = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor', dsh: 'DeepSeek Harness', antigravity: 'Antigravity' };
export const SHORT = lazy({ claude: 'Claude', codex: 'Codex', cursor: 'Cursor', dsh: 'DSH', antigravity: 'AGY', you: tk('agent.you') });
// 后加的几家（Gemini CLI、Windsurf……）和自己接的客户端：名字、颜色从应用的 agent 描述里来（插件的 catalog.mjs），
// 读到时登记进上面几张表，别处照常用 AG[a].name。颜色直接是色值；没有像素标志的画成色块加一两个字母（icons.js 的 brand）
export const agentName = id => AG[id]?.name || String(id || AG.unknown.name).replace(/^x-/, '');
export const LETTER = {};
export function registerAgent(a, { name, short, color, letter } = {}) {
  if (!a || a === 'you') return;
  if (!AG[a]) AG[a] = { name: name || a, c: color || 'var(--mut)' };
  if (!APP[a]) APP[a] = name || a;
  if (!SHORT[a]) SHORT[a] = short || name || a;
  if (letter && !LETTER[a]) LETTER[a] = letter;
}

// 思考强度：名字和几格
export const TH = lazy({ low: [tk('effort.low'), 1], medium: [tk('effort.medium'), 2], high: [tk('effort.high'), 3], xhigh: [tk('effort.xhigh'), 4], max: [tk('effort.max'), 5], ultra: [tk('effort.ultra'), 6] });
// 对话的状态（契约里的 state）：名字和颜色变量
export const ST = lazy({ run: [tk('state.run'), 'var(--run)'], wait: [tk('state.wait'), 'var(--wait)'], error: [tk('state.error'), 'var(--wait)'], idle: [tk('state.idle'), 'var(--idle)'], done: [tk('state.done'), 'var(--ok)'] });
// 对话在做什么（契约里的 activity），形象按它挑动作
export const ACT = lazy({ thinking: tk('act.thinking'), reading: tk('act.reading'), typing: tk('act.typing'), building: tk('act.building'), testing: tk('act.testing'), delegating: tk('act.delegating'), waiting: tk('act.waiting') });

// 任务的状态（契约里纸条的 state）
export const TS = lazy({
  asking: [tk('task.asking'), 'var(--wait)'], queued: [tk('task.queued'), 'var(--run)'], flying: [tk('task.flying'), 'var(--run)'], delivered: [tk('task.delivered'), 'var(--run)'],
  home: [tk('task.home'), 'var(--ok)'], refused: [tk('task.refused'), 'var(--idle)'], lost: [tk('task.lost'), 'var(--wait)'],
  failed: [tk('task.failed'), 'var(--wait)'], // 经 pigeon run 交给 Codex 的活跑失败了（契约里纸条没有这个状态，只有派活记录有）
  stopped: [tk('task.stopped'), 'var(--mut)'], // 有人让它停下的（pigeon stop、这里点的停止）：不是失败，用灰色，不用失败的橙色
});
// 点过停止、却查不到进程停没停（task.unsure）：不说已停止，也不说没回音
export const tsOf = task => (task.unsure ? [t('task.unconfirmed'), 'var(--wait)'] : TS[task.state]);
// 还没结束、能停下的（排队、进行中、已送达）
export const STOPPABLE = ['queued', 'flying', 'delivered'];
// 还在路上的（连线上有鸽子在走）
export const LIVE = ['queued', 'flying', 'delivered'];
// 没发出的原因（契约里的 reason）
export const REASON = lazy({ blocked: tk('reason.blocked'), timeout: tk('reason.timeout'), no_target: tk('reason.no_target'), max_hops: tk('reason.max_hops'), offline: tk('reason.offline'), snoozed: tk('reason.snoozed') });
// 刘海里等你的三类事
// Claude Code 接活的三档，见 destination.js 的 accessOf
export const ACCESS = lazy({ read: tk('chan.access.read'), edit: tk('chan.access.edit'), text: tk('chan.access.text') });
export const ACCESS_TIP = lazy({ read: tk('chan.access.tip.read'), edit: tk('chan.access.tip.edit'), text: tk('chan.access.tip.text') });
export const QK = lazy({ cross: tk('queue.kind.cross'), relay: tk('queue.kind.relay'), split: tk('queue.kind.split'), edit: tk('queue.kind.edit') });

// 接入页：一个 agent 能不能发、能不能收。对用户说能力，不说研发进度。图标颜色：yes 绿、part 黄、nope 灰
export const CAP = lazy({
  out: { yes: tk('cap.out.yes'), part: tk('cap.out.part'), nope: tk('cap.out.nope') },
  in: { yes: tk('cap.in.yes'), part: tk('cap.in.part'), nope: tk('cap.in.nope') },
  legend: { yes: tk('cap.legend.yes'), part: tk('cap.legend.part'), nope: tk('cap.legend.nope') },
});

// 设置面板里的配色：[值, 名字, 四个色块的变量]。色块读的是那套配色自己的变量，见 app.css 的 .pal-*
export const PALETTES = lazy([['classic', tk('palette.classic')], ['pigeon', tk('palette.pigeon')]]);
// 指挥台的场景样式。第一版只做简洁，其余三种是实验
export const SKINS = lazy([['plain', tk('skin.plain')], ['manor', tk('skin.manor')], ['office', tk('skin.office')], ['loft', tk('skin.loft')]]);
// crossTimeoutSec：跨设备发送等几秒没人点就不发（契约里的 post.crossTimeoutSec）
// light、lightWhen、ears、shape 是刘海的灯效、什么时候亮、两侧、外形，bars 是横条里显示哪些 agent、顺序和颜色
// （契约里的 perch.*，选项和规整见 core/notch.js；bars 空数组就是默认）
// lang 是界面语言：system 跟随系统，或者 zh-Hans、zh-Hant、en（契约里的 language）
export const SETTINGS0 = { lang: 'system', theme: 'system', palette: 'classic', scene: 'on', lines: 'pixel', stageStroke: 'auto', stageLayout: 'left', stageCols: 0, stageRows: 0, stageIcon: 56, notch: 'on', quota: 'hover', skin: 'plain', crossTimeoutSec: 90, light: 'bars', lightWhen: 'always', ears: 'full', shape: 'auto', bars: [] };
// 纯外观的设置：只记在浏览器里，不进应用的设置文件（契约“第一版重构补充的接口”）
export const LOOKS = ['theme', 'palette', 'scene', 'lines', 'stageStroke', 'skin', 'stageLayout', 'stageCols', 'stageRows', 'stageIcon'];

// agent 描述（插件 catalog.mjs 里的一句介绍、位置的名字、怎么接、怎么生效）显示时按统一的键取词（agents.<id>.blurb、agents.<id>.place.<位置>……），
// 词表里没有就用描述里的原文（自己接的客户端、以后新加的几家）
export const catText = (key, text) => (has(key) ? t(key) : text);
