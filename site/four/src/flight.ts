import { BODY, LEGS, WING, type Run } from './bird-data'

// 翻页转场：鸽子从屏幕边上把新页拉出来，新页跟在它身后一格一格露出来。往后翻从右边拉，往回翻从左边拉。
// 新页是真的 DOM，用 clip-path 裁；鸽子、闪块、碎屑画在上面一层画布里。

const DURATION = 900
const WAKE = 5 // 离鸽子最远的行落后几格
const NOISE = 3
const MAX_LAG = WAKE + NOISE

type Bit = { x: number; y: number; vx: number; vy: number; s: number; c: string; born: number; life: number }

type Scene = { draw: (t: number, now: number, y: number) => void; at: (x: number) => number }

const hash = (a: number, b: number) => {
  const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453
  return n - Math.floor(n)
}

export class Flight {
  busy = false
  private readonly ctx: CanvasRenderingContext2D
  private bits: Bit[] = []
  private raf = 0
  private finish: (() => void) | null = null
  private held: { page: HTMLElement; scene: Scene; t: number; want: number; y: number; wantY: number; off: () => void; gone?: () => void } | null = null
  private w = 0
  private h = 0

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!
    // 切走标签页时动画帧会停，直接落地，免得回来卡在半路
    document.addEventListener('visibilitychange', () => document.hidden && this.finish?.())
    addEventListener('resize', () => (this.kill(), this.finish?.()))
  }

  private fit() {
    const dpr = Math.min(devicePixelRatio || 1, 2)
    this.w = innerWidth
    this.h = innerHeight
    this.canvas.width = Math.round(this.w * dpr)
    this.canvas.height = Math.round(this.h * dpr)
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }

  /** 一趟飞行怎么画。dir 是鸽子飞的方向；它从屏幕边上出来，越往里越大。 */
  private scene(page: HTMLElement, dir: 1 | -1, color: string): Scene {
    this.fit()
    const { ctx, w, h } = this
    const unit = parseFloat(getComputedStyle(page).getPropertyValue('--u')) || 6
    const cell = Math.max(20, Math.round(unit) * 4)
    const rows = Math.ceil(h / cell)
    const birdW = Math.max(w * 0.36, Math.min(w * 0.78, 320))
    const p = birdW / 23
    const seed = Math.random() * 100
    // 鸽子在哪一行，哪一行就露得最靠前
    const lagAt = (r: number, y: number) => {
      const far = Math.min(1, Math.abs((r + 0.5) * cell - y) / (h / 2))
      // 两行一组起伏，边缘才是大块锯齿而不是毛刺
      return Math.round(far ** 1.6 * WAKE + hash(r >> 1, seed) * (NOISE - 1) + hash(r, seed + 9))
    }
    const startX = 0
    const endX = w + birdW * 0.34 + (MAX_LAG + 1) * cell
    const accents = ['#dc2328', '#1c1d21', '#ffffff', color, color, '#4fc3b0']
    let lastFront = -99
    const t0 = performance.now()
    const mx = (x: number, width = 0) => (dir === 1 ? x : w - x - width)
    const birdAt = (t: number) => startX + (endX - startX) * (t * 0.55 + t * t * (3 - 2 * t) * 0.45)

    page.style.clipPath = 'inset(0 0 0 100%)'

    const draw = (t: number, now: number, y: number) => {
      ctx.clearRect(0, 0, w, h)
      const birdX = birdAt(t)
      const size = Math.min(1, 0.34 + (birdX / w) * 1.1)
      const front = Math.floor((birdX - birdW * 0.32 * size) / cell)

      // 主体是一条阶梯折线，前面再散几个先到的格子
      let d = `M${mx(0)} 0`
      let extra = ''
      for (let r = 0; r < rows; r++) {
        const edge = front - lagAt(r, y)
        const x = Math.max(0, edge * cell)
        d += `H${mx(x)}V${(r + 1) * cell}`
        for (let k = 0; k < 4; k++) {
          const c = edge + k
          if (c < 0 || c * cell > w) continue
          const early = hash(c, r + seed) < [0.5, 0.26, 0.12, 0.05][k]!
          if (early) extra += `M${mx(c * cell)} ${r * cell}h${dir * cell}v${cell}h${-dir * cell}z`
          // 刚翻开的格子先闪一下纯色，再露出内容
          if ((early && k > 0) || (k === 0 && hash(r, c + seed) < 0.3)) {
            ctx.fillStyle = k > 1 && hash(c + 3, r) < 0.35 ? accents[(c + r) % 3]! : color
            ctx.fillRect(mx(c * cell, cell), r * cell, cell, cell)
          }
        }
      }
      page.style.clipPath = `path("${d}H${mx(0)}Z${extra}")`

      if (front > lastFront && front > -2) {
        for (let i = 0; i < 4; i++) {
          const r = Math.floor(Math.random() * rows)
          const x = (front - lagAt(r, y)) * cell
          if (x < -cell || x > w) continue
          this.bits.push({
            x: mx(x), y: (r + 0.5) * cell,
            vx: dir * (40 + Math.random() * 260), vy: -120 + Math.random() * 160,
            s: Math.max(4, Math.round(cell * (0.14 + Math.random() * 0.26))),
            c: accents[Math.floor(Math.random() * accents.length)]!,
            born: now, life: 450 + Math.random() * 500,
          })
        }
      }
      lastFront = front

      this.drawBits(now)
      this.drawBird(mx(birdX), y - h * 0.04 * Math.sin(Math.PI * t), p * size, dir, (now - t0) / DURATION)
    }
    // 鸽子要在 x 处，该走到几成
    const at = (x: number) => {
      const want = mx(x)
      let lo = 0
      let hi = 1
      for (let i = 0; i < 18; i++) {
        const mid = (lo + hi) / 2
        if (birdAt(mid) < want) lo = mid
        else hi = mid
      }
      return lo
    }
    return { draw, at }
  }

  /** 正被拽着露出来的那一页 */
  get holding() {
    return this.held?.page ?? null
  }

  /** 拽着鸽子到 x、y，新页露到哪跟到哪。off 在放弃时把页面收回去。 */
  pull(page: HTMLElement, dir: 1 | -1, color: string, x: number, y: number, off: () => void) {
    if (this.busy) return
    if (!this.held) {
      cancelAnimationFrame(this.raf)
      const held = (this.held = { page, scene: this.scene(page, dir, color), t: 0, want: 0, y, wantY: y, off } as NonNullable<Flight['held']>)
      const frame = (now: number) => {
        if (this.held !== held) return
        held.t += (held.want - held.t) * (held.gone ? 0.2 : 0.4)
        held.y += (held.wantY - held.y) * 0.3
        if (held.gone && held.t < 0.012) return this.kill()
        held.scene.draw(held.t, now, held.y)
        this.raf = requestAnimationFrame(frame)
      }
      this.raf = requestAnimationFrame(frame)
    }
    this.held.gone = undefined
    this.held.want = this.held.scene.at(x)
    this.held.wantY = y
  }

  /** 没拽够就松手：退回边上 */
  back() {
    if (!this.held) return
    this.held.want = 0
    this.held.gone = () => {}
  }

  kill() {
    const { held } = this
    if (!held) return
    this.held = null
    cancelAnimationFrame(this.raf)
    held.off()
    held.page.style.clipPath = ''
    this.bits = []
    this.ctx.clearRect(0, 0, this.w, this.h)
  }

  /** dir 为 -1 时从右边拉到左边，1 反过来。half 在飞过一半时调用一次。正拽着这一页就从手里接着飞。 */
  run(page: HTMLElement, dir: 1 | -1, color: string, half: () => void): Promise<void> {
    cancelAnimationFrame(this.raf)
    const from = this.held?.page === page ? this.held.t : 0
    const scene = this.held?.page === page ? this.held.scene : this.scene(page, dir, color)
    const y = this.held?.page === page ? this.held.y : innerHeight * 0.46
    this.held = null
    this.busy = true
    const { ctx } = this
    const t0 = performance.now()
    let halfway = false

    return new Promise((resolve) => {
      const land = () => {
        if (!this.finish) return
        this.finish = null
        clearTimeout(guard)
        if (!halfway) half()
        page.style.clipPath = ''
        this.busy = false
        resolve()
      }
      this.finish = land
      const guard = setTimeout(land, DURATION + 700)

      const frame = (now: number) => {
        const t = Math.min(1, from + Math.max(0, (now - t0) / DURATION))
        if (this.finish === land) {
          scene.draw(t, now, y)
          if (!halfway && t > 0.62) {
            halfway = true
            half()
          }
          if (t >= 1) land()
        } else {
          ctx.clearRect(0, 0, this.w, this.h)
          this.drawBits(now)
        }

        if (this.busy || this.bits.length) this.raf = requestAnimationFrame(frame)
        else ctx.clearRect(0, 0, this.w, this.h)
      }
      this.raf = requestAnimationFrame(frame)
    })
  }

  private drawBits(now: number) {
    const { ctx } = this
    this.bits = this.bits.filter((b) => now - b.born < b.life)
    for (const b of this.bits) {
      const s = Math.max(0, now - b.born) / 1000
      const left = 1 - (s * 1000) / b.life
      const size = Math.ceil(b.s * Math.min(1, left * 2))
      ctx.fillStyle = b.c
      ctx.fillRect(Math.round(b.x + b.vx * s * (1 - s * 0.4)), Math.round(b.y + b.vy * s + 420 * s * s), size, size)
    }
  }

  private drawBird(x: number, y: number, p: number, dir: number, t: number) {
    const { ctx } = this
    const beat = t * Math.PI * 2 * 3.2
    ctx.save()
    ctx.translate(x, y + Math.sin(beat) * p * 0.45)
    ctx.scale(dir, 1)
    ctx.rotate(-0.05 + Math.sin(beat - 0.8) * 0.035)
    ctx.scale(p, p)
    ctx.translate(-10.5, -8)
    // 每格多画一丝，旋转时不漏缝
    const runs = (list: readonly Run[]) => {
      for (const [rx, ry, rw, c] of list) {
        ctx.fillStyle = c
        ctx.fillRect(rx, ry, rw + 0.04, 1.04)
      }
    }
    // 信筒挂在脚下，比身子慢半拍地晃
    ctx.save()
    ctx.translate(11, 12)
    ctx.rotate(0.05 + Math.sin(beat - 1.7) * 0.07)
    ctx.translate(-11, -12)
    runs(LEGS)
    ctx.fillStyle = '#fffaf0'
    ctx.fillRect(4.4, 13, 3, 3.4)
    ctx.fillStyle = '#cbb894'
    ctx.fillRect(4.4, 16, 3, 0.9)
    ctx.fillStyle = '#dc2328'
    ctx.beginPath()
    ctx.roundRect(5.4, 12.9, 11.4, 4.6, 1.7)
    ctx.fill()
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(7.6, 12.9, 0.8, 4.6)
    ctx.restore()

    runs(BODY)
    ctx.translate(12, 6.5)
    ctx.rotate(((9 + Math.cos(beat) * 35) * Math.PI) / 180)
    ctx.translate(-12, -6.5)
    runs(WING)
    ctx.restore()
  }
}
