// 由 index.html 生成英文页 en/index.html。漏翻一句就报错，不会悄悄留中文。
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 软件里的叫法照 docs/images/stage.en.png，咖啡店的例子照 promo/film.js
const words = {
  'Pigeon 信鸽：给多个 Agent 派活': 'Pigeon: Dispatch tasks across coding agents',
  '开源桌面工具。在 Claude Code 或 Codex 里派活给本机或另一台电脑上的 Agent，结果回到原对话。': 'Open source desktop app. Hand off tasks from Claude Code or Codex to agents on this or another computer, and get the results back in your chat.',
  'Pigeon 官网首屏：指挥台里 Claude 把活派给 Codex、Antigravity 和 DeepSeek，右边是协作时间线': 'Pigeon home: Claude hands tasks to Codex, Antigravity and DeepSeek, with the activity timeline on the right', 'Pigeon 信鸽': 'Pigeon',
  'Pigeon 首页': 'Pigeon home', '翻页': 'Pages', '在 GitHub 看源码': 'Source on GitHub', '声音': 'Sound',
  '交回': 'Return', '进度': 'Track', '下载': 'Get',
  '托信鸽': 'Send work', '去派活，': 'by pigeon.', '等回信。': 'Get it back.',
  '还有更多 AI 在路上': 'More AIs on the way', '更多在路上': 'More to come',
  '指挥台': 'Overview', '2 进行中': '2 Active', '1 回信': '1 Reply', '进行中': 'Active', '最近派发': 'Recent', '已交回': 'Returned', '这台 Mac': 'This Mac', '工作室的 Mac': 'Studio Mac', '空闲': 'Idle', '派活': 'Assign',
  '协作时间线': 'Activity timeline', '文案写好了': 'Copy is ready', '现在': 'Now', '等': 'awaiting', '、': ', ', '回信': '', '晨屿咖啡新品页': 'Isle & Dawn launch page',
  '画主图': 'Hero image', '写文案': 'Copy', '搭页面': 'Page',
  '点谁，谁来当指挥。': 'Click one: it leads.', '拖进窗口，换它干活。': 'Drag one in: it works.',
  '带个活去': 'Take this.', '在': 'Ask in', '里交代一句，Pigeon 把活派给别的 Agent，做完送回原对话。': 'and Pigeon hands it to other agents, then brings the result back.',
  '下载 macOS 版': 'Download for macOS',
  '写好要求，': 'Write it,', '信鸽起飞。': 'it flies.',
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
  '已送达': 'DONE', '下载 Pigeon，': 'Get Pigeon,', '寄出第一单。': 'send a task.',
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
  const only = core.match(/^(.+)，只接活$/)
  if (only) return `${a}${only[1]}, receives work only${b}`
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
      description: 'Open source desktop app. Hand off tasks from Claude Code or Codex to agents on this or another computer, and get the results back in your chat.',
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
  .replace('<span>交回</span><b data-who="boss">', '<span>to</span><b data-who="boss">')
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
