# Pigeon 宣传片分镜（精修版，57 秒，1920×1080，60 帧）

**主题**：一个 agent 开口，一群 agent 开工 / Ask one agent. Get a whole team.

**一句话**：每个 AI 各有所长。说一声，活就交给最擅长的那个，不用自己切窗口、粘贴、再发送。

**贯穿全片的物件**：标志上的红色信筒，跟着它就能看懂任务去了哪。

**示例任务**：给虚构品牌「晨屿咖啡 / Isle & Dawn」做新品页。Claude 拆任务并验收，Codex 画主图，Antigravity 写文案，DeepSeek 搭页面。

| 时间 | 画面与动效 | 中文字幕 | English |
|---|---|---|---|
| 0–7.5 s 痛点 | 四个窗口各自标着擅长什么。光标拖着纸条来回复制粘贴，越来越快，路线缠成一团，计数到 24，急停 | 每个 AI，各有所长。/ 切换、粘贴、再发送，全靠你。 | Every agent has a strength. / But you do the copy-paste. |
| 7.5–11.5 s 转折 | 线团收成信筒，铺满画面，再缩回鸽子腿上 | 说一声，交给最擅长的。 | Just ask. The right one gets it. |
| 11.5–17.6 s 说一句 | Claude Code 里打出任务，文字卷成信筒，鸽子叼走 | 在原来的对话里，说一句。 | Ask once, right where you work. |
| 17.6–28 s 分工 | 信筒一拆三。主图由粗到细显影，标题三选一，页面一块块搭好。三只鸽子飞回，拼成新品页 | 各做各最擅长的。/ 做好了，飞回原来的对话。 | Each does what it does best. / Results fly back to your chat. |
| 28–34.2 s 验收 | 扫描线扫过页面，前两项通过，第三项发现按钮压住副标题。Claude 顺手改好，30.7 秒落到位，红框变绿，再把成品交给你 | Claude 验收，小问题顺手修。/ 改好，交到你手上。 | Claude reviews, and fixes the small stuff. / Fixed, checked, and yours. |
| 34.2–39.8 s 刘海 | 放大的像素鸽横穿画面转场。信鸽从发件方那段灯条起飞，沿抛物线落到收件方。面板展开：Claude 的对话在最上面，它派出去的三件用一条橙线挂在下面，状态逐个变成完成 | 不用切窗口，看一眼刘海。 | No switching. Just glance up. |
| 39.8–43.6 s 时间线 | 鸽子从刘海飞近镜头，带出真实的频道页，六条交接逐行出现 | 每一次交接，都看得见。 | Every handoff, on one timeline. |
| 43.6–51.4 s 规则和额度 | 四类活各走各的线。Codex 额度降到 8%，生图改走备选 | 哪类活给谁，你来定。/ 额度低了，换备选接着做。 | You decide who does what. / Low on quota? A backup steps in. |
| 51.4–57 s 收尾 | 信筒落下，鸽子从信筒处显现，口号、GitHub 地址、支持的系统 | 一个 agent 开口，一群 agent 开工。 | Ask one agent. Get a whole team. |

**素材**
- 咖啡主图由 Codex 通过 Pigeon 生成（`assets/hero.jpg`）。
- 刘海面板和频道页是演示页的真实截图，示例数据在截图时替换（`capture.mjs`）。面板里按派活关系缩进的样子，Mac 应用的原生刘海也已改好，随 1.1.1 发布。
- 刘海灯条和抛物线飞行按 `web/src/views/hud.js` 的 `flyNotch` 重画。规则和额度那一段是示意图，对应产品里“额度不够时”的备选设置。

**声音**：配乐是 Poofy Reel，署名文字在 `music/CREDITS.md`。点击、翅膀等拟音由 `audio.mjs` 生成并混音，成片响度 -16 LUFS。
- 开头 24 次复制粘贴踩着配乐的速度，一拍一下，再到半拍、四分之一拍、八分之一拍。每敲一下“粘贴”出一小截配乐，先像从电话里传来，越贴越清楚。6.6 秒全停，7.5 秒音乐正式进来。
- 卡点表在 `beat.js`，画面和拟音都从那里换算时间。

**预览和出片**：在本目录起一个静态服务器，打开 `index.html?lang=zh` 或 `?lang=en` 就能播放（无声）。`build.sh` 渲染两版成片到 `out/`。

**先不介绍**：发往别的电脑前的放行确认。功能还没测完，以后再加。
