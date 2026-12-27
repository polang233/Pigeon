// 由 index.html 生成英文页 en/index.html。漏翻一句就报错，不会悄悄留中文。
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 软件里的叫法照 docs/images/stage.en.png，咖啡店的例子照 promo/film.js
const words = {
  'Pigeon：喊一声，几家 AI 来帮忙': 'Pigeon: one shout and your AIs pitch in',
  '开源桌面小工具。在 Claude Code 里说一句，Pigeon 就叫 Codex、DeepSeek 等别家 AI 帮忙，做完送回原对话。': 'An open source desktop app. Ask in Claude Code and Pigeon gets Codex, DeepSeek and other AIs to help, then brings the results back to your chat.',
  'Pigeon 官网首屏：在 Claude Code 里喊一声，Codex、Antigravity 和 DeepSeek 一起帮忙': 'Pigeon home: one shout in Claude Code and Codex, Antigravity and DeepSeek pitch in',
  'Pigeon 首页': 'Pigeon home', '翻页': 'Pages', '在 GitHub 看源码': 'Source on GitHub',
  '叫人': 'Call', '说一句': 'Ask', '送回来': 'Return', '看进度': 'Track', '下载': 'Get',
  '喊一声，': 'One shout,', '几家 AI': 'your AIs', '来帮忙。': 'pitch in.',
  '还有更多 AI 在路上': 'More AIs on the way', '更多在路上': 'More to come',
  '指挥台': 'Overview', '3 进行中': '3 Active', '派活': 'Assign',
  '协作时间线': 'Activity timeline', '晨屿咖啡新品页': 'Isle & Dawn launch page',
  '画主图': 'Hero image', '写文案': 'Copy', '搭页面': 'Page',
  '点谁，谁来当指挥。': 'Click one: it leads.', '拖进窗口，换它干活。': 'Drag one in: it works.',
  '帮个忙！': 'Help!', '在': 'Ask in', '里说一句，Pigeon 就叫别家 AI 来做，做完送回来。': 'and Pigeon gets other AIs to do it, then brings it back.',
  '下载 macOS 版': 'Download for macOS',
  '说一句，': 'Say it,', '活就派': 'and it’s ', '出去了。': 'sent.',
  '今天做点什么？': 'What are we making today?', '再说点什么…': 'Say more…',
  '给「晨屿咖啡」做个新品页，主图让 Codex 画，文案让 Antigravity 写，页面让 DeepSeek 搭。': 'Make a launch page for Isle & Dawn Coffee. Codex draws, Antigravity writes, DeepSeek builds.',
  'Claude：': 'Claude:', '好，分给三家，做完我来拼。': 'On it. Splitting it three ways.', '已派出': 'Sent',
  '分头做，': 'Made apart, ', '送回来拼好。': 'back as one.', '拆开看': 'Take apart',
  '晨屿咖啡': 'Isle & Dawn', '豆子': 'Beans', '门店': 'Stores', '订阅': 'Subscribe',
  '海面上一只冒着热气的陶杯': 'A steaming clay cup on the sea', '把清晨，': 'Morning, brewed', '泡成一座岛。': 'into an island.', '尝一杯': 'Try a cup',
  'Codex 画主图': 'Codex: image', 'Antigravity 写文案': 'Antigravity: copy', 'DeepSeek 搭页面': 'DeepSeek: page',
  '抬头就知道': 'Progress,', '做到哪了。': 'at a glance.',
  'Pigeon 刘海界面：Codex、Antigravity、DeepSeek 三家都在干活。': 'Pigeon in the notch: Codex, Antigravity and DeepSeek are all working.',
  'Pigeon 刘海界面：Codex 和 Antigravity 刚完成，DeepSeek 还在干活。': 'Pigeon in the notch: Codex and Antigravity are done, DeepSeek is still working.',
  'Pigeon 刘海界面：三家都刚完成。': 'Pigeon in the notch: all three are done.',
  '谁接的、几时交回，': 'Who took it, when it’s back:', '频道里一条条都连着。': 'one channel shows it all.',
  '0:48 交回': 'back in 0:48', '1:52 交回': 'back in 1:52', '2:36 交回': 'back in 2:36', '拖动看进度': 'Drag to see progress',
  '已送达': 'DONE', '下载 Pigeon，': 'Get Pigeon,', '喊一声试试。': 'give a shout.',
  'Windows 预览版': 'Windows guide (Chinese)', '源码': 'Source',
  '免费开源，MIT 许可。': 'Free and open source, MIT license.', '需要 macOS 14+ 和 Node.js 22.15+': 'Needs macOS 14+ and Node.js 22.15+',
  '能接的 AI': 'AIs you can connect',
}
const han = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/
const used = new Set()
const missing = []
const t = (s) => {
  if (!han.test(s)) return s
  const [, a, core, b] = s.match(/^(\s*)([\s\S]*?)(\s*)$/)
  const lead = core.match(/^让 (.+) 当指挥$/)
  if (lead) return `${a}Make ${lead[1]} the lead${b}`
  if (!(core in words)) return missing.push(core), s
  used.add(core)
  return a + words[core].replaceAll('&', '&amp;') + b
}

const jsonLdEn = JSON.stringify({
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'WebSite',
      name: 'Pigeon',
      url: 'https://pigeonai.dev/en/',
      inLanguage: 'en',
      description: 'An open source desktop app. Ask in Claude Code and Pigeon gets Codex, DeepSeek and other AIs to help, then brings the results back to your chat.',
    },
    {
      '@type': 'SoftwareApplication',
      name: 'Pigeon',
      url: 'https://pigeonai.dev/en/',
      image: 'https://pigeonai.dev/og-en.png',
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'macOS 14+, Windows x64 (Preview)',
      softwareRequirements: 'Node.js 22.15+',
      license: 'https://github.com/polang233/Pigeon/blob/main/LICENSE',
      codeRepository: 'https://github.com/polang233/Pigeon',
      downloadUrl: 'https://github.com/polang233/Pigeon/releases/latest',
      isAccessibleForFree: true,
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
      description: 'Free and open source (MIT license) desktop app for coordinating multiple coding agents on macOS 14+ and Windows (preview).',
    },
  ],
}, null, 2)

let html = await readFile(path.join(root, 'index.html'), 'utf8')
html = html
  .replace(/<!--[\s\S]*?-->\n?/g, '')
  .replace(/^\s*\/\/.*\n/gm, '')
  .replace('<html lang="zh-CN">', '<html lang="en">')
  .replace('<link rel="canonical" href="https://pigeonai.dev/">', '<link rel="canonical" href="https://pigeonai.dev/en/">')
  .replace('<meta property="og:locale" content="zh_CN">', '<meta property="og:locale" content="en_US">')
  .replace('<meta property="og:locale:alternate" content="en_US">', '<meta property="og:locale:alternate" content="zh_CN">')
  .replace('<meta property="og:url" content="https://pigeonai.dev/">', '<meta property="og:url" content="https://pigeonai.dev/en/">')
  .replaceAll('https://pigeonai.dev/og-zh.png', 'https://pigeonai.dev/og-en.png')
  .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, `<script type="application/ld+json">\n${jsonLdEn}\n</script>`)
  .replace(/<a class="lang".*?<\/a>/, '<a class="lang" href="../" hreflang="zh-CN" aria-label="切换到中文"><span lang="zh-CN">§</span><span class="now">EN</span></a>')
  .replace(/(notch-\d)\.png/g, '$1-en.png')
const keep = '切换到中文'
html = html
  .replace(/\b(content|alt|aria-label|data-name)="([^"]*)"/g, (m, k, v) => (v === keep ? m : `${k}="${t(v)}"`))
  .replace(/>([^<]+)</g, (m, v) => `>${t(v)}<`)
  .replace('§', '中')
const extra = Object.keys(words).filter((k) => !used.has(k))
if (missing.length || extra.length) {
  console.error('英文页没对上。缺翻译：', missing, '多余：', extra)
  process.exit(1)
}
await mkdir(path.join(root, 'en'), { recursive: true })
await writeFile(path.join(root, 'en/index.html'), html)
