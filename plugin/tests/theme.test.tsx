// 用 Claude Code 自己的测试器跑：claude plugin test plugin
import { expect, mock, test } from 'claude-code/testing'

const SVG = "<svg xmlns='http://www.w3.org/2000/svg' style='--m:0s'/>"
const moment = (start: number, dark: boolean) => ({ start, dark, tint: '#112233', opacity: 0.5, svg: SVG })
const pick = (id: string) => JSON.stringify({ version: 1, id, moments: id ? [moment(6, false), moment(21, true)] : [] })

test('开着的对话跟着 Pigeon 的选择换主题', async ($, on) => {
  let text: string | undefined
  let mtimeMs = 1
  const calls: string[] = []
  const clock = mock.clock(on, { now: new Date(2026, 11, 29, 20, 59, 50).getTime() })
  const choose = async (next: string | undefined) => { text = next; mtimeMs++; await clock.advance(1100) }
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', (_, e) => {
    expect(e.path).toBe('/home/me/.claude/pigeon-theme.json')
    if (text === undefined) throw new Error('ENOENT')
    return { value: { kind: 'file' as const, size: text.length, mtimeMs, isLink: false } }
  })
  on('fs.read', () => ({ value: text ?? '' }))
  on('theme.set', (_, e) => { calls.push((e.backdrop as { scene: string }).scene + ':' + e.overrideColorScheme); return { value: { isDrawn: true as const, requestId: 't' } } })
  on('theme.clear', () => { calls.push('clear'); return { value: { isDrawn: false as const, reason: 'cleared' } } })
  on('ui.log', () => ({ value: undefined }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(2000)
  expect(calls).toEqual([]) // 没选过主题，什么都不动
  await choose(pick('harbor'))
  await choose(pick('moon-keep'))
  expect(calls).toEqual(['harbor:light', 'moon-keep:light'])
  await clock.advance(10000) // 过了 21 点换成夜里
  expect(calls.slice(2)).toEqual(['moon-keep:dark'])
  await choose('写坏了')
  expect(calls.length).toBe(3) // 读不懂时留着现在的
  await choose(pick(''))
  await choose(pick('harbor'))
  await choose(undefined) // 文件被清掉也恢复原样
  expect(calls.slice(3)).toEqual(['clear', 'harbor:dark', 'clear'])
})
