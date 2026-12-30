import { Flight } from './flight'
import { setupTurn } from './turn'
import { play, setupSound } from './sfx'

declare global {
  interface Window { pigeonReady?: boolean }
}

const $$ = <T extends HTMLElement>(s: string, from: ParentNode = document) => [...from.querySelectorAll<T>(s)]
const pages = $$('.page')
const links = $$<HTMLAnchorElement>('.notch a')
const next = document.querySelector<HTMLAnchorElement>('.next')!
const status = document.querySelector<HTMLElement>('[role=status]')!
const theme = document.querySelector<HTMLMetaElement>('meta[name=theme-color]')!
const flight = new Flight(document.querySelector('canvas')!)
const still = matchMedia('(prefers-reduced-motion: reduce)')
const title = document.title
const en = document.documentElement.lang === 'en'
// 页面上的字在 scripts/en.mjs 里翻，这里只管脚本现写的几句
const say = (zh: string, english: string) => (en ? english : zh)

const fromHash = () => {
  const n = Number(location.hash.slice(1))
  return Number.isInteger(n) && n >= 1 && n <= pages.length ? n - 1 : 0
}

let current = fromHash()
let timers: number[] = []
const later = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, ms))

// ---------- 每页的小动作 ----------

const asset = import.meta.glob<string>('./assets/*.svg', { eager: true, query: '?url', import: 'default' })
const art = (name: string) => asset[`./assets/${name}.svg`]!

// 第 1 页：点谁谁当指挥。hat 是工帽往下挪几格；only 的两家在 README 里写明只能接活
const crew: Record<string, { name: string; app?: string; hat?: number; only?: true }> = {
  claude: { name: 'Claude', app: 'Claude Code', hat: 3 },
  codex: { name: 'Codex' },
  antigravity: { name: 'Antigravity', hat: 1 },
  dsh: { name: 'DeepSeek', app: 'DeepSeek Harness', hat: 3 },
  cursor: { name: 'Cursor' },
  gemini: { name: 'Gemini', app: 'Gemini CLI' },
  copilot: { name: 'Copilot', app: 'GitHub Copilot' },
  cline: { name: 'Cline', app: 'Cline CLI' },
  opencode: { name: 'OpenCode', only: true },
  minimax: { name: 'MiniMax', only: true },
}
// 指挥台里的线：从指挥手边出发，分到三家；送活的鸽子是指挥那家的颜色
const scene = document.querySelector<HTMLElement>('.scene')!
const wires = scene.querySelector<SVGSVGElement>('.wires')!
const mail = scene.querySelector<HTMLElement>('.mail')!
const nodes = $$('.node', scene)
const trail = scene.querySelector<HTMLElement>('.trail')!
const people = $$('[data-who]', trail)
const inks: Record<string, string> = { claude: '#d97757', codex: '#12916f', antigravity: '#1a73e8', dsh: '#4d6bfe', cursor: '#555963', gemini: '#7c5cd6', copilot: '#c2508f', cline: '#cf8a12', opencode: '#8a6a4a', minimax: '#e0503f' }
let sender = 'claude'
function wire(who = sender) {
  sender = who
  const o = scene.getBoundingClientRect()
  const b = scene.querySelector('.boss')!.getBoundingClientRect()
  const x0 = Math.round(b.right - o.left + 4)
  const y0 = Math.round(b.top - o.top + b.height * 0.72)
  const lines = nodes.map((n) => {
    const t = n.querySelector('.tile')!.getBoundingClientRect()
    const x1 = Math.round(t.left - o.left - 10)
    const y1 = Math.round(t.top - o.top + t.height / 2)
    const mid = Math.round(innerWidth <= 760 ? (x0 + x1) / 2 : x1 - Math.min(90, t.width))
    const r = Math.min(14, Math.abs(y1 - y0) / 2, Math.abs(x1 - mid))
    const s = Math.sign(y1 - y0)
    const end = `V${y1 - s * r}Q${mid} ${y1} ${mid + r} ${y1}H${x1}`
    // 交回了的只留自己那一小段实线，公用的那段让给还在干活的
    return { x1, y1, run: n.dataset.state === 'run', stub: `M${mid} ${y1 - s * r}Q${mid} ${y1} ${mid + r} ${y1}H${x1}`, d: `M${x0} ${y0}H${mid - r}Q${mid} ${y0} ${mid} ${y0 + s * r}${end}` }
  })
  // 从下往上画，共用的那一段留给最上面一家
  wires.innerHTML = lines.map((l, i) => `<g stroke="${inks[nodes[i]!.dataset.agent!]}">${l.run ? `<path class="run" d="${l.d}"/>` : `<path d="${l.stub}"/>`}<path d="M${l.x1 - 6} ${l.y1 - 5}l6 5-6 5"/></g>`).reverse().join('')
  mail.innerHTML = lines.filter((l) => l.run).map((l, i) => `<img src="${art(`${who}-fly`)}" alt="" style="offset-path:path('${l.d}');animation-delay:${i * 1.3}s">`).join('')
  cast(who)
}
// 时间线跟着现在的指挥和三家换名字、换颜色
function cast(who = sender) {
  trail.style.setProperty('--boss', inks[who]!)
  nodes.forEach((n, i) => trail.style.setProperty(`--n${i}`, inks[n.dataset.agent!]!))
  for (const el of people) {
    const k = el.dataset.who!
    el.textContent = crew[k === 'boss' ? who : nodes[Number(k)]!.dataset.agent!]!.name
    el.style.setProperty('--c', `var(--${k === 'boss' ? k : `n${k}`})`)
  }
}
{
  const caller = document.querySelector<HTMLElement>('.caller')!
  const boss = caller.querySelector<HTMLElement>('.boss')!
  const body = boss.querySelector<HTMLImageElement>('.body')!
  const hat = boss.querySelector<HTMLElement>('.hat')!
  const shout = caller.querySelector<HTMLElement>('.shout')!
  const where = document.querySelector<HTMLElement>('.where')!
  let chief = 'claude'
  let busy = false
  const label = (slot: HTMLElement) => slot.querySelector<HTMLElement>('.name') ?? slot.querySelector<HTMLElement>('span')!
  const put = (slot: HTMLElement, who: string) => {
    slot.dataset.agent = who
    const bird = slot.querySelector<HTMLImageElement>('.bird')
    if (bird) bird.src = art(`${who}-carry`)
    else {
      slot.querySelector<HTMLImageElement>('.rest')!.src = art(`${who}-rest`)
      slot.querySelector<HTMLImageElement>('.fly')!.src = art(`${who}-carry`)
    }
    slot.querySelector<HTMLImageElement>('.who')!.src = art(`icon-${who}`)
    label(slot).textContent = crew[who]!.name
    slot.ariaLabel = crew[who]!.only
      ? say(`${crew[who]!.name}，只接活`, `${crew[who]!.name}, receives work only`)
      : say(`让 ${crew[who]!.name} 当指挥`, `Make ${crew[who]!.name} the lead`)
  }
  const crown = (who: string) => {
    chief = who
    body.src = art(`boss-${who}`)
    boss.style.setProperty('--hat', String(crew[who]!.hat ?? 0))
    where.textContent = crew[who]!.app ?? crew[who]!.name
    wire(who)
    status.textContent = say(`现在由 ${where.textContent} 当指挥`, `${where.textContent} is now the lead`)
  }
  // 正在飞的小像。用户又动手时立刻飞完，不让人等动画
  const flying = new Set<Animation>()
  const hurry = () => flying.forEach((a) => a.finish())
  // 一张小像从 a 飞到 b，走一道弧线
  const toss = (src: string, a: DOMRect, b: DOMRect, lift: number) => {
    const img = new Image()
    img.src = src
    img.className = 'toss'
    img.style.cssText = `left:${a.left}px;top:${a.top}px;width:${a.width}px;height:${a.height}px`
    document.body.append(img)
    const x = b.left + b.width / 2 - a.left - a.width / 2
    const y = b.top + b.height / 2 - a.top - a.height / 2
    const k = b.width / a.width
    const fly = img.animate([
      { transform: 'none' },
      { transform: `translate(${x / 2}px,${y / 2 - lift}px) scale(${(1 + k) / 2})`, easing: 'ease-in' },
      { transform: `translate(${x}px,${y}px) scale(${k})` },
    ], { duration: 520, easing: 'ease-out', fill: 'forwards' })
    flying.add(fly)
    return fly.finished.finally(() => (flying.delete(fly), img.remove()))
  }
  const slots = $$('.scene button[data-agent]')
  const pop = (el: Element) => still.matches || el.animate([{ transform: 'scale(.8)' }, { transform: 'scale(1.12)', offset: 0.5 }, { transform: 'none' }], { duration: 320, easing: 'ease-out' })
  const refuse = (slot: HTMLElement) => {
    const who = slot.dataset.agent!
    const text = label(slot)
    slot.classList.add('no')
    play('pick', { rate: 0.7 })
    text.textContent = slot.matches('.far') ? say('我只接活，拖我进窗口', 'I don’t lead. Drag me in!') : say('我只接活', 'I don’t lead')
    status.textContent = say(`${crew[who]!.name} 只接活，不当指挥`, `${crew[who]!.name} takes tasks but can’t lead`)
    window.setTimeout(() => {
      slot.classList.remove('no')
      if (slot.dataset.agent === who) text.textContent = crew[who]!.name
    }, 1800)
  }
  // 让这个位置上的来当指挥，原来的指挥换到它的位置
  const promote = async (slot: HTMLElement, start?: DOMRect) => {
    const who = slot.dataset.agent!
    if (busy) return
    if (crew[who]!.only) return refuse(slot)
    const old = chief
    if (still.matches) {
      put(slot, old)
      crown(who)
      play('drop')
      return
    }
    busy = true
    if (!start) play('pick')
    const mark = slot.querySelector<HTMLElement>('.who')!
    const home = mark.getBoundingClientRect()
    const from = start ?? home
    const to = body.getBoundingClientRect()
    // 工帽先跳起来等着，两边对调，再落到新指挥头上
    caller.classList.add('swap')
    const up = hat.animate([{ translate: '0 0' }, { translate: '0 -16%' }], { duration: 260, easing: 'ease-out', fill: 'forwards' })
    mark.style.opacity = '0'
    body.style.opacity = '0'
    await Promise.all([toss(art(`boss-${who}`), new DOMRect(from.left, from.top - from.width * 0.06, from.width, from.width * 1.125), to, start ? 0 : 90), toss(art(`icon-${old}`), new DOMRect(to.left, to.top + to.height - to.width, to.width, to.width), home, -40)])
    put(slot, old)
    crown(who)
    mark.style.opacity = ''
    body.style.opacity = ''
    up.cancel()
    // 工帽落到头上的那一下
    play('drop', { after: 230 })
    hat.animate([{ translate: '0 -16%', easing: 'ease-in' }, { translate: '0 0', offset: 0.55 }, { translate: '0 -9%', offset: 0.75 }, { translate: '0 0' }], { duration: 420 })
    body.animate([{ transform: 'none', offset: 0.5 }, { transform: 'scale(1.08,.9)', offset: 0.62 }, { transform: 'none' }], { duration: 420 })
    caller.classList.remove('swap')
    shout.animate([{ transform: 'scale(0)' }, { transform: 'none' }], { duration: 240, delay: 240, easing: 'steps(3)', fill: 'backwards' })
    busy = false
  }
  // 两个位置对调：拖来的落下，被换下的飞回对方原处
  const trade = async (src: HTMLElement, to: HTMLElement) => {
    const a = src.dataset.agent!
    const b = to.dataset.agent!
    const there = to.querySelector('.who')!.getBoundingClientRect()
    const mark = src.querySelector<HTMLElement>('.who')!
    put(to, a)
    wire()
    play('drop', { rate: 1.15 })
    pop(to.querySelector('.tile') ?? to.querySelector('.hover')!)
    status.textContent = say(`${crew[a]!.name} 换下 ${crew[b]!.name}`, `${crew[a]!.name} replaces ${crew[b]!.name}`)
    if (!still.matches) {
      busy = true
      mark.style.opacity = '0'
      await toss(art(`icon-${b}`), there, mark.getBoundingClientRect(), 50)
      mark.style.opacity = ''
      busy = false
    }
    put(src, b)
    wire()
  }

  // ---- 拖动：拖进窗口换人干活，拖到指挥身上就换指挥 ----
  // 手指要按住片刻才算拖，快速一滑仍然是翻页
  let hold: { src: HTMLElement; x: number; y: number; touch: boolean } | null = null
  let press = 0
  let ghost: HTMLElement | null = null
  let over: HTMLElement | null = null
  let dragged = false
  const within = (el: Element, x: number, y: number, pad: number) => {
    const r = el.getBoundingClientRect()
    return x > r.left - pad && x < r.right + pad && y > r.top - pad && y < r.bottom + pad
  }
  const targetAt = (x: number, y: number) => [boss, ...nodes, ...slots].find((el) => el !== hold!.src && within(el, x, y, el.matches('.node') ? 18 : 6)) ?? null
  const lift = () => {
    const { src, x, y } = hold!
    dragged = true
    play('pick')
    const who = src === boss ? chief : src.dataset.agent!
    ghost = document.createElement('div')
    ghost.className = 'held'
    ghost.innerHTML = `<img class="bird" src="${art(`${who}-carry`)}" alt=""><img class="who" src="${art(`icon-${who}`)}" alt="">`
    ghost.style.translate = `${x}px ${y}px`
    document.body.append(ghost)
    src.classList.add('lifted')
    scene.classList.add('dragging')
  }
  const letGo = () => {
    clearTimeout(press)
    hold?.src.classList.remove('lifted')
    over?.classList.remove('over')
    scene.classList.remove('dragging')
    hold = over = ghost = null
  }
  // 没放对地方，飞回去
  const goHome = () => {
    if (!hold) return
    const { src } = hold
    const g = ghost
    letGo()
    if (!g) return
    if (still.matches) return g.remove()
    const home = (src.querySelector('.who') ?? body).getBoundingClientRect()
    g.animate([{ translate: g.style.translate }, { translate: `${home.left + home.width / 2}px ${home.top + home.height / 2}px`, opacity: 0.4 }], { duration: 300, easing: 'ease-in-out' }).finished.finally(() => g.remove())
  }
  const drop = () => {
    const { src } = hold!
    const to = over
    if (!ghost || !to) return goHome()
    if (to === boss && crew[src.dataset.agent!]!.only) {
      goHome()
      return refuse(src)
    }
    const at = ghost.querySelector('.who')!.getBoundingClientRect()
    ghost.remove()
    letGo()
    if (to === boss) void promote(src, at)
    else if (src === boss) void promote(to)
    else void trade(src, to)
  }
  for (const src of [boss, ...slots]) {
    src.addEventListener('dragstart', (e) => e.preventDefault())
    src.addEventListener('pointerdown', (e) => {
      if (e.button || !e.isPrimary) return
      // 上一次没收到松手就先收拾干净，绝不留着挡路
      goHome()
      hurry()
      dragged = false
      hold = { src, x: e.clientX, y: e.clientY, touch: e.pointerType === 'touch' }
      if (hold.touch) press = window.setTimeout(() => hold && lift(), 200)
      try { src.setPointerCapture(e.pointerId) } catch { /* 手指已经离开 */ }
    })
    if (src !== boss) src.addEventListener('click', () => (dragged ? (dragged = false) : void promote(src)))
  }
  // 移动和松手都在整个窗口上听，元素丢了捕获也收得到
  addEventListener('pointermove', (e) => {
    if (!hold || !e.isPrimary) return
    // 在窗口外面松的手：回来时按键已经抬起
    if (!hold.touch && !(e.buttons & 1)) return goHome()
    if (!ghost) {
      if (Math.hypot(e.clientX - hold.x, e.clientY - hold.y) < 7) return
      if (hold.touch) return letGo()
      lift()
    }
    ghost!.style.translate = `${e.clientX}px ${e.clientY}px`
    const t = targetAt(e.clientX, e.clientY)
    if (t !== over) {
      over?.classList.remove('over')
      t?.classList.add('over')
      over = t
    }
  })
  addEventListener('pointerup', (e) => {
    if (!hold || !e.isPrimary) return
    drop()
    // 只吞掉这次松手带出来的点击
    window.setTimeout(() => (dragged = false))
  })
  addEventListener('pointercancel', goHome)
  addEventListener('blur', goHome)
}

// 第 2 页：先打字，发出去，Claude 回话，再一只只派走
const chat = document.querySelector<HTMLElement>('.chat')!
const typed = chat.querySelector<HTMLElement>('.typed')!
const line = chat.querySelector('.me')!.textContent!
const talk = (step: number) => (chat.dataset.step = String(step))
function playChat() {
  talk(0)
  typed.textContent = ''
  // 英文字数多，打字总时长封顶
  const key = Math.min(30, 1700 / line.length)
  for (let i = 1; i <= line.length; i++) later(250 + i * key, () => {
    typed.textContent = line.slice(0, i)
    if (i % 3 === 1) play('key', { rate: 0.94 + Math.random() * 0.14 })
  })
  const sent = 250 + line.length * key + 260
  later(sent, () => {
    typed.textContent = ''
    talk(1)
    play('pick')
    chat.querySelector('.composer b')!.animate([{ transform: 'scale(.82)' }, { transform: 'none' }], { duration: 220, easing: 'ease-out' })
  })
  // 三只鸽子一只比一只调高
  ;[800, 1350, 1700, 2050].forEach((ms, i) => later(sent + ms, () => {
    talk([2, 2.1, 2.2, 4][i]!)
    if (i) play('send', { rate: [1, 1.12, 1.26][i - 1]! })
  }))
}

// 进度页：时间走到哪，分支线画到哪，刘海跟着换
const shots = $$('.panel figure')
const graph = document.querySelector<HTMLElement>('.graph')!
const scrub = graph.querySelector<HTMLInputElement>('.scrub')!
const clock = graph.querySelector('time')!
const jobs = $$('.job', graph)
scrub.hidden = false
// 面板里每家一行，盖在截图对应的位置上：没接到活时暗着，在干时底色跟着线往前铺，交回时亮一下换成完成的样子
const panel = document.querySelector<HTMLElement>('.panel')!
const rows = jobs.map((j) => {
  const row = document.createElement('div')
  row.className = `row ${j.classList[1]!.replace('j', 'r')}`
  row.append(document.createElement('i'), document.createElement('b'))
  row.querySelector('i')!.style.backgroundImage = `url("${shots[2]!.querySelector('img')!.src}")`
  panel.append(row)
  return row
})
// 横向位置对应的真实时刻（10 点过后的秒数），取自频道截图
const marks: [number, number][] = [[0, 2260], [0.05, 2280], [0.2, 2340], [0.46, 2388], [0.5, 2392], [0.54, 2400], [0.95, 2556], [1, 2570]]
const trunk = graph.querySelector('.trunk')!
const setTime = (t: number, live = false) => {
  graph.style.setProperty('--t', String(t))
  scrub.value = String(Math.round(t * 1000))
  const k = Math.max(1, marks.findIndex((m) => m[0] >= t))
  const [a, b] = [marks[k - 1]!, marks[k]!]
  const sec = a[1] + ((b[1] - a[1]) * (t - a[0])) / (b[0] - a[0])
  clock.textContent = `10:${Math.floor(sec / 60)}`
  scrub.setAttribute('aria-valuetext', clock.textContent)
  let done = 0
  jobs.forEach((j, i) => {
    const [from, to] = [Number(j.dataset.from), Number(j.dataset.to)]
    const back = t >= to
    if (live && back && !j.classList.contains('back')) {
      // 交回了：响一声，等着的指挥跳一下
      play('done')
      if (!still.matches) trunk.animate([{ transform: 'none' }, { transform: 'translateY(-28%)', offset: 0.4 }, { transform: 'none' }], { duration: 360, easing: 'steps(6)' })
    }
    for (const el of [j, rows[i]!]) {
      el.classList.toggle('out', t >= from)
      el.classList.toggle('back', back)
    }
    rows[i]!.style.setProperty('--done', String(Math.min(1, Math.max(0, (t - from) / (to - from)))))
    if (back) done++
  })
  const shot = done === 3 ? 2 : done === 2 ? 1 : 0
  shots.forEach((f, i) => f.classList.toggle('now', i === shot))
}
let run = 0
const stopRun = () => cancelAnimationFrame(run)
const playTime = () => {
  stopRun()
  const t0 = performance.now()
  const tick = (now: number) => {
    const t = Math.min(1, Math.max(0, (now - t0 - 450) / 6500))
    setTime(t, true)
    if (t < 1) run = requestAnimationFrame(tick)
  }
  run = requestAnimationFrame(tick)
}
scrub.addEventListener('input', () => (stopRun(), setTime(Number(scrub.value) / 1000, true)))
scrub.addEventListener('pointerdown', stopRun)

// 第 3 页：进来时散着，往下滑先拼好，再滑才翻页；往回滑反过来
const work = document.querySelector<HTMLElement>('.work')!
const join = document.querySelector<HTMLButtonElement>('.join')!
join.hidden = false
let moving = 0
// 三下扣响，最后一下对上最后一块落位
const JOIN_AT = 300
const setApart = (on: boolean, move = !still.matches) => {
  if (move && work.classList.contains('apart') !== on) {
    clearTimeout(moving)
    work.classList.add('moving')
    moving = window.setTimeout(() => {
      work.classList.remove('moving')
      if (on) return
      // 拼好了，三只鸽子挨个蹦一下
      $$('.rest', work).forEach((b, i) => b.animate([{ translate: '0 0' }, { translate: '0 -18%', offset: 0.4 }, { translate: '0 0' }], { duration: 300, delay: i * 90, easing: 'steps(5)' }))
    }, 1150)
  }
  if (work.classList.contains('apart') !== on && (move || still.matches) && work.closest('.on')) play(on ? 'pick' : 'join', { after: on || still.matches ? 0 : JOIN_AT })
  work.classList.toggle('apart', on)
  join.textContent = on ? say('拼起来', 'Put together') : say('拆开看', 'Take apart')
  signpost()
}
const toggle = () => {
  stopTimers()
  setApart(!work.classList.contains('apart'))
}
join.addEventListener('click', toggle)
work.addEventListener('click', toggle)

const stopTimers = () => {
  timers.forEach(clearTimeout)
  timers = []
  stopRun()
}

function enter(n: number) {
  stopTimers()
  pages[n]!.classList.add('on')
  const slow = !still.matches
  if (n === 0) {
    if (slow) later(1500, () => (wire(), scene.classList.add('wired')))
    else (wire(), scene.classList.add('wired'))
  }
  if (n === 1) {
    if (slow) playChat()
    else talk(4)
  }
  // 邮票拍下，再盖戳
  if (n === 4) {
    if (slow) (play('drop', { after: 240 }), play('drop', { after: 660, rate: 0.8 }))
    else play('drop')
  }
  if (n === 3) {
    // 新页扫过刘海就展开，不等整页落定
    if (slow) (later(90, () => unfold(true)), playTime())
    else setTime(1)
  }
}
// 新页露出来之前先摆成开场的样子
function prepare(n: number, dir: number) {
  if (n === 0) scene.classList.remove('wired')
  if (n === 1 && !still.matches) (talk(0), (typed.textContent = ''))
  if (n === 2) setApart(dir > 0, false)
  if (n === 3) setTime(0)
}

// ---------- 翻页 ----------

// 翻页的提示：写着下一步去哪，从边上漏进来下一页的颜色。怎么动在 turn.ts
function signpost() {
  if (next.classList.contains('away')) return
  const to = pages[current + 1]
  next.hidden = !to
  if (!to) return
  const joining = current === 2 && work.classList.contains('apart')
  const name = joining ? say('拼起来', 'Join') : to.dataset.name!
  next.href = `#${current + 2}`
  next.querySelector('.to')!.textContent = name
  next.ariaLabel = joining ? name : say(`下一页：${name}`, `Next page: ${name}`)
  next.style.setProperty('--to', getComputedStyle(to).getPropertyValue('--bg'))
}
// 翻页时提示先让开，新页落定后再出来
function arrive() {
  next.classList.remove('away')
  signpost()
}

function mark(n: number, announce: boolean) {
  const name = pages[n]!.dataset.name!
  links.forEach((a, i) => (i === n ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')))
  document.title = n ? `${name} · Pigeon` : title
  theme.content = getComputedStyle(pages[n]!).getPropertyValue('--bg').trim()
  if (announce) status.textContent = say(`第 ${n + 1} 页，共 ${pages.length} 页：${name}`, `Page ${n + 1} of ${pages.length}: ${name}`)
}

function settle(n: number) {
  pages.forEach((p, i) => {
    p.classList.toggle('shown', i === n)
    p.classList.remove('incoming')
    if (i !== n) p.classList.remove('on')
    p.inert = i !== n
  })
  measure()
}

// 第 4 页的面板是从刘海里长出来的：落定后展开，要走时先收回去
const notch = document.querySelector<HTMLElement>('.notch')!
const unfold = (on: boolean) => {
  document.documentElement.style.setProperty('--nw', `${notch.offsetWidth}px`)
  if (on) document.documentElement.style.setProperty('--ph', `${panel.offsetHeight}px`)
  document.documentElement.classList.toggle('unfolded', on)
}

async function go(n: number, push = true) {
  if (flight.busy || n === current || !pages[n]) return
  const from = pages[current]!
  const to = pages[n]!
  if (flight.holding !== to) flight.kill()
  const dir = n > current ? 1 : -1
  const lostFocus = from.contains(document.activeElement) || (document.activeElement === next && n === pages.length - 1)
  current = n
  if (push) history.pushState(null, '', `#${n + 1}`)
  mark(n, true)
  unfold(false)
  to.scrollTop = 0
  from.inert = true
  to.inert = false

  if (!still.matches) next.classList.add('away')
  stopTimers()
  prepare(n, dir)
  if (still.matches) enter(n)
  else {
    to.classList.add('shown', 'incoming')
    play('flap')
    await flight.run(to, dir > 0 ? -1 : 1, getComputedStyle(to).backgroundColor, () => enter(n))
  }
  settle(n)
  unfold(n === 3)
  arrive()
  if (lostFocus) to.querySelector<HTMLElement>('h1, h2')!.focus({ preventScroll: true })
  // 飞的时候用户又按了浏览器后退：落地后补上
  const want = fromHash()
  if (want !== current) void go(want, false)
}

const step = (d: 1 | -1) => {
  if (flight.busy || scene.classList.contains('dragging')) return
  if (current === 2) {
    if (work.classList.contains('moving')) return
    if (work.classList.contains('apart') === d > 0) {
      setApart(d < 0)
      return
    }
  }
  void go(current + d)
}

addEventListener('popstate', () => void go(fromHash(), false))
document.addEventListener('click', (e) => {
  const a = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#"]')
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  e.preventDefault()
  if (a === next) step(1)
  else void go(Number(a.hash.slice(1)) - 1)
})

setupTurn({
  next, still, step,
  busy: () => flight.busy,
  pull: (x, y) => {
    const to = pages[current + 1]
    if (!to || flight.busy || (current === 2 && work.classList.contains('apart'))) return false
    if (!flight.holding) {
      prepare(current + 1, 1)
      unfold(false)
      to.scrollTop = 0
      to.classList.add('shown', 'incoming')
    }
    flight.pull(to, -1, getComputedStyle(to).backgroundColor, x, y, () => {
      to.classList.remove('shown', 'incoming')
      unfold(current === 3)
    })
    return true
  },
  letGo: () => flight.back(),
})

// 下载按钮直接指到最新一版的安装包；问不到 GitHub 就还是去最新发布页
fetch('https://api.github.com/repos/polang233/pigeon/releases/latest')
  .then((r) => (r.ok ? r.json() : null))
  .then((r: { assets?: { name: string; browser_download_url: string }[] } | null) => {
    const url = r?.assets?.find((a) => a.name.endsWith('.dmg'))?.browser_download_url
    if (url?.startsWith('https://github.com/polang233/')) $$<HTMLAnchorElement>('.tube').forEach((a) => (a.href = url))
  })
  .catch(() => {})

// 换语言时留在同一页
const lang = document.querySelector<HTMLAnchorElement>('.lang')!
lang.addEventListener('click', (e) => {
  lang.hash = `#${current + 1}`
  if (still.matches || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  // 滑块先拨过去，再换页
  e.preventDefault()
  lang.classList.add('flip')
  window.setTimeout(() => location.assign(lang.href), 220)
})
addEventListener('pageshow', () => lang.classList.remove('flip'))

// ---------- 手势：一次只翻一页 ----------

// 屏幕太矮、字放得太大时，页面自己可以上下滚，滚到头才翻页
const measure = () => {
  const p = pages[current]!
  p.classList.toggle('scrolls', p.scrollHeight > p.clientHeight + 2)
}
const canScroll = (dy: number) => {
  const p = pages[current]!
  if (!p.classList.contains('scrolls')) return false
  return dy > 0 ? p.scrollTop + p.clientHeight < p.scrollHeight - 2 : p.scrollTop > 1
}

let lastWheel = 0
let turnedAt = -1e4
let armed = true
let sum = 0
let calm = 0
let rising = 0
addEventListener('wheel', (e) => {
  if (e.ctrlKey) return
  const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY)
  const d = (horizontal ? e.deltaX : e.deltaY) * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 400 : 1)
  const now = performance.now()
  if (!horizontal && canScroll(d)) {
    lastWheel = now
    armed = false
    return
  }
  e.preventDefault()
  const size = Math.abs(d)
  if (now - lastWheel > 180) {
    armed = true
    sum = 0
  } else if (!armed && now - turnedAt > 1050) {
    // 触控板余势是一路变小的；突然又连着变大，说明手又推了一次
    rising = size > calm * 1.8 + 12 ? rising + 1 : 0
    if (rising >= 2) {
      armed = true
      sum = 0
    }
  }
  calm = calm * 0.7 + size * 0.3
  lastWheel = now
  if (flight.busy) armed = false
  if (!armed) return
  sum += d
  if (Math.abs(sum) < 30) return
  armed = false
  rising = 0
  turnedAt = now
  step(sum > 0 ? 1 : -1)
}, { passive: false })

let touch: { x: number; y: number } | null = null
addEventListener('touchstart', (e) => {
  touch = e.touches.length === 1 && e.target !== scrub && !next.contains(e.target as Node) ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY } : null
}, { passive: true })
addEventListener('touchmove', (e) => {
  if (!touch || e.touches.length !== 1 || scene.classList.contains('dragging')) return
  const dx = touch.x - e.touches[0]!.clientX
  const dy = touch.y - e.touches[0]!.clientY
  const horizontal = Math.abs(dx) > Math.abs(dy)
  const d = horizontal ? dx : dy
  if (Math.abs(d) < 44) return
  if (!horizontal && canScroll(d)) return
  touch = null
  step(d > 0 ? 1 : -1)
}, { passive: true })

addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return
  if (e.target === scrub && e.key.startsWith('Arrow')) return
  const onControl = (e.target as Element).closest?.('a, button')
  const vertical = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
  if (vertical && canScroll(vertical)) return
  let act: (() => void) | undefined
  if (['ArrowRight', 'ArrowDown', 'PageDown'].includes(e.key)) act = () => step(1)
  else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) act = () => step(-1)
  else if (e.key === ' ' && !onControl) act = () => step(e.shiftKey ? -1 : 1)
  else if (e.key === 'Home') act = () => void go(0)
  else if (e.key === 'End') act = () => void go(pages.length - 1)
  if (!act) return
  e.preventDefault()
  if (!e.repeat) act()
})
addEventListener('resize', () => (measure(), wire(), unfold(current === 3 && !flight.busy)))

cast()
setupSound(document.querySelector<HTMLButtonElement>('.sound')!)

// ---------- 开场 ----------
mark(current, false)
if (current === 2) setApart(true, false)
settle(current)
unfold(current === 3)
arrive()
enter(current)
document.documentElement.classList.add('js')
window.pigeonReady = true
