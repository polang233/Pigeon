// 音效：点过或按过键才加载、才出声（浏览器也只允许这样）。开关记在本机。
// no-inline：小文件若内联成 data:，会被 _headers 里的 connect-src 拦下
const files = import.meta.glob<string>('./assets/sfx/*.wav', { eager: true, query: '?url&no-inline', import: 'default' })
const KEY = 'pigeon-sound'
// 各自的音量，和同一个声音最短隔多久才能再响
const mix = {
  flap: [0.5, 300], key: [0.18, 60], send: [0.4, 80], pick: [0.35, 60],
  drop: [0.5, 80], join: [0.5, 300], done: [0.4, 140],
} as const
export type Sound = keyof typeof mix

const recall = () => {
  try { return localStorage.getItem(KEY) !== 'off' } catch { return true }
}
let on = recall()
let ctx: AudioContext | null = null
const buffers = new Map<string, AudioBuffer>()
const last = new Map<string, number>()
// 已经排上、还没响完的。关声音或离开页面时全部取消，免得回来后补响
const pending = new Set<AudioBufferSourceNode>()

function hush() {
  for (const source of pending) source.stop()
  pending.clear()
  last.clear()
  void ctx?.suspend().catch(() => {})
}

function wake() {
  if (!on) return
  if (ctx) return void (ctx.state !== 'running' && ctx.resume().catch(() => {}))
  if (!('AudioContext' in window)) return
  const c = (ctx = new AudioContext())
  for (const [path, url] of Object.entries(files)) {
    fetch(url).then((r) => r.arrayBuffer()).then((b) => c.decodeAudioData(b))
      .then((b) => buffers.set(path.match(/(\w+)\.wav$/)![1]!, b)).catch(() => {})
  }
}

/** after 是多少毫秒后响，rate 改快慢和音高 */
export function play(name: Sound, { after = 0, rate = 1 } = {}) {
  const buffer = buffers.get(name)
  if (!on || !ctx || ctx.state !== 'running' || !buffer || document.hidden) return
  const [volume, gap] = mix[name]
  const at = ctx.currentTime + after / 1000
  if (Math.abs(at - (last.get(name) ?? -9)) * 1000 < gap) return
  last.set(name, at)
  const source = ctx.createBufferSource()
  const gain = ctx.createGain()
  source.buffer = buffer
  source.playbackRate.value = rate
  gain.gain.value = volume
  source.connect(gain).connect(ctx.destination)
  pending.add(source)
  source.onended = () => pending.delete(source)
  source.start(at)
}

export function setupSound(button: HTMLButtonElement) {
  const show = () => button.setAttribute('aria-pressed', String(on))
  show()
  button.hidden = false
  for (const type of ['pointerup', 'keydown', 'click']) addEventListener(type, wake, { capture: true, passive: true })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hush()
    else if (on) void ctx?.resume().catch(() => {})
  })
  button.addEventListener('click', () => {
    on = !on
    try { localStorage.setItem(KEY, on ? 'on' : 'off') } catch { /* 存不了就只管这一次 */ }
    show()
    if (!on) return hush()
    wake()
    // 刚打开时应一声，让人知道多大声
    window.setTimeout(() => play('pick'), 120)
  })
}
