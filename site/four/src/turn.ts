// 翻页：鸽子在右边探头，抓住往左拽，把下一页拉出来；点一下也行。

type Host = {
  next: HTMLAnchorElement
  still: MediaQueryList
  step: (d: 1 | -1) => void
  /** 拽着鸽子到 x、y；返回 false 表示这一步不能拽着走 */
  pull: (x: number, y: number) => boolean
  letGo: () => void
  busy: () => boolean
}

export function setupTurn({ next, still, step, pull, letGo, busy }: Host) {
  // 鼠标离右边越近，鸽子探出来越多
  addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return
    const far = Math.abs(e.clientY - innerHeight / 2) / innerHeight
    const near = Math.max(0, 1 - (innerWidth - e.clientX) / (innerWidth * 0.2)) * Math.max(0, 1 - far * 1.4)
    next.style.setProperty('--near', near.toFixed(2))
    next.classList.toggle('near', near > 0.35)
  })
  document.documentElement.addEventListener('pointerleave', () => {
    next.style.setProperty('--near', '0')
    next.classList.remove('near')
  })

  let grab: { x: number; y: number; id: number; moved: boolean; pulling: boolean; last: number; vx: number; at: number } | null = null
  let swallow = false
  const drop = () => {
    grab = null
    next.classList.remove('gripped')
  }
  next.addEventListener('dragstart', (e) => e.preventDefault())
  next.addEventListener('pointerdown', (e) => {
    swallow = false
    if (e.button || busy()) return
    grab = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false, pulling: false, last: e.clientX, vx: 0, at: e.timeStamp }
  })
  addEventListener('pointermove', (e) => {
    if (!grab || e.pointerId !== grab.id) return
    if (!grab.moved && Math.hypot(e.clientX - grab.x, e.clientY - grab.y) < 6) return
    grab.moved = true
    next.classList.add('gripped')
    grab.vx = (e.clientX - grab.last) / Math.max(1, e.timeStamp - grab.at)
    grab.last = e.clientX
    grab.at = e.timeStamp
    if (!still.matches) grab.pulling = pull(e.clientX, e.clientY)
  })
  addEventListener('pointerup', (e) => {
    if (!grab || e.pointerId !== grab.id) return
    const g = grab
    drop()
    if (!g.moved) return
    swallow = true
    // 点击紧跟着松手来；没来就别吞下一次
    window.setTimeout(() => (swallow = false), 50)
    // 拽过约四分之一，或往左一甩，就翻
    if (e.clientX < innerWidth * 0.76 || (g.vx < -0.5 && g.x - e.clientX > 30)) step(1)
    else if (g.pulling) letGo()
  })
  const cancel = () => {
    if (!grab) return
    const { pulling } = grab
    drop()
    if (pulling) letGo()
  }
  addEventListener('pointercancel', cancel)
  addEventListener('blur', cancel)
  next.addEventListener('click', (e) => {
    if (!swallow) return
    e.preventDefault()
    e.stopPropagation()
    swallow = false
  })
}
