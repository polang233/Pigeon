// 实时换 Claude 的背景主题。Pigeon 应用把选中的主题写进 Claude 设置目录下的 pigeon-theme.json，
// 这里每秒看一次那个文件，变了就当场换，不用新开对话。格式见 docs/CONTRACT.md「Claude 主题」。
// 主题的画面全在那个文件里，加新主题不用改插件。只有桌面版和手机版会画，终端保持原样。
import type { Register, ThemeSetArgs } from 'claude-code'

import { BLUR, COLORS, NIGHT_COLORS } from './colors.js'
import { makeColors } from './make-colors.js'

export type Moment = { start: number; dark: boolean; tint: string; opacity: number; svg: string }
export type Theme = { id: string; moments: Moment[] }

const POLL_MS = 1000
// 画面里所有动作从 --m 起算。写成从固定时刻起的秒数，应用重画或换时段时动作能接上
const MOTION = '--m:0s'
const EPOCH = Date.UTC(2026, 0, 1)
// Claude 能收的画面长度上限
const LIMIT = 131072
// 整个文件的上限，超过的不读，和应用一致
const FILE_LIMIT = 16 * 1024 * 1024

/** 读出选中的主题。空的、停用的、格式不对的都算没有 */
export function parseTheme(text: string): Theme | undefined {
  const x = JSON.parse(text) as { version?: unknown; id?: unknown; moments?: unknown }
  if (x.version !== 1 || typeof x.id !== 'string' || x.id === '' || !Array.isArray(x.moments)) return undefined
  const moments = (x.moments as Partial<Moment>[]).filter(
    (m): m is Moment =>
      typeof m.start === 'number' && typeof m.dark === 'boolean' && typeof m.tint === 'string' && typeof m.opacity === 'number' && typeof m.svg === 'string' && m.svg.length <= LIMIT,
  )
  return moments.length > 0 ? { id: x.id, moments: moments.sort((a, b) => a.start - b.start) } : undefined
}

/** 这个钟点该放哪一段。比第一段还早的，算前一天最后一段 */
export function momentAt(theme: Theme, ms: number): Moment | undefined {
  const d = new Date(ms)
  const hour = d.getHours() + d.getMinutes() / 60
  let at = theme.moments[theme.moments.length - 1]
  for (const m of theme.moments) if (m.start <= hour) at = m
  return at
}

function sourceOf(svg: string, ms: number): string {
  const out = svg.replace(MOTION, '--m:-' + Math.max(0, Math.round((ms - EPOCH) / 1000)) + 's')
  return out.length <= LIMIT ? out : svg
}

// 用到时才算配色，没选主题的对话不花这个时间
let palettes: { light: ThemeSetArgs['colors']; dark: ThemeSetArgs['colors'] } | undefined
function lookOf(id: string, m: Moment): ThemeSetArgs {
  palettes ??= { light: makeColors(COLORS).theme, dark: makeColors(NIGHT_COLORS).theme }
  return {
    colors: m.dark ? palettes.dark : palettes.light,
    overrideColorScheme: m.dark ? 'dark' : 'light',
    backdrop: { scene: id, glass: { blur: BLUR, tint: m.tint, opacity: m.opacity } },
  }
}

export const register: Register = on => {
  let theme: Theme | undefined
  let shown: Moment | undefined
  let source = ''
  let version = ''
  let busy = false
  let logged = ''

  on('session.start', async ($, e, next) => {
    // 同一个错误只记一次，每秒重试时不刷屏
    const log = (error: unknown) => {
      const text = 'Pigeon theme: ' + String(error)
      if (text !== logged) $.ui.log(text)
      logged = text
    }
    const check = async (file: string) => {
      if (busy) return
      busy = true
      try {
        const stat = await $.fs.stat(file).catch(() => undefined)
        const v = stat === undefined ? '' : stat.size + ':' + stat.mtimeMs
        if (v !== version) {
          const text = stat === undefined ? undefined : stat.size <= FILE_LIMIT ? await $.fs.read(file) : ''
          // 读到了就记下这一版。内容读不懂时留着现在的主题，等文件再变
          version = v
          try {
            theme = text === undefined ? undefined : parseTheme(text)
          } catch (error) {
            log(error)
          }
        }
        if (theme === undefined) {
          // 只收自己放上去的，不动别的插件设的主题。没收成的下一秒再收
          if (shown !== undefined) await $.theme.clear()
          shown = undefined
          return
        }
        const now = await $.clock.now()
        const m = momentAt(theme, now)
        if (m === undefined || m === shown) return
        const old = { shown, source }
        source = sourceOf(m.svg, now)
        shown = m
        try {
          await $.theme.set(lookOf(theme.id, m))
        } catch (error) {
          // 没换成，画面退回原来那张，下一秒再试
          shown = old.shown
          source = old.source
          throw error
        }
        logged = ''
        $.ui.invalidate('ui.render')
      } catch (error) {
        log(error)
      } finally {
        busy = false
      }
    }
    // 换主题出什么错都不能挡住对话启动
    try {
      const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE')) ?? ''
      const file = ((await $.env.get('CLAUDE_CONFIG_DIR')) || home + '/.claude') + '/pigeon-theme.json'
      await check(file)
      $.clock.every(POLL_MS, () => void check(file))
    } catch (error) {
      log(error)
    }
    return next(e)
  })

  on('ui.render', { component: 'Backdrop' }, ($, e, next) => {
    if (e.props.plugin !== $.plugin.name || shown === undefined) return next(e)
    if (e.surface !== 'desktop' && e.surface !== 'mobile') return next(e)
    const { Svg } = $.ui.resolve(e)
    return <Svg source={source} alt="" isInteractive />
  })
}
