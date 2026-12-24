# 配乐

- `score.wav`：当前成片用的配乐，`build.sh` 会把它和拟音混在一起。现在放的是 Poofy Reel（每分钟 93 拍，7.505 秒进歌，整首没有剪接）。发布时要署名，文字在 `CREDITS.md`。
- `post/score.mjs`：没用上的原创候选「小邮局」的谱和乐器，`node post/score.mjs` 约 3 秒重新生成。没有采样，不用署名。
- `free/cut.mjs`：把一首现成曲子剪进 57 秒。
- `tracks.json`、`page.mjs`：试听对比页的曲目信息和生成脚本，页面在 `../out/配乐试听.html`。
- `PROMPT.md`：想用音乐模型再生成时的提示词和画面重音。
- `codex/verify.py`：Codex 写的检查脚本，查时长、峰值、响度和重音位置。

## 免费候选的许可

| 曲子 | 作者 | 许可 | 来源 |
|---|---|---|---|
| The Show Must Be Go | Kevin MacLeod | CC BY 4.0 | incompetech.com |
| Poofy Reel | Kevin MacLeod | CC BY 4.0 | incompetech.com |
| Hackbeat | Kevin MacLeod | CC BY 4.0 | incompetech.com |
| Goblin Tinker Soldier Spy | Kevin MacLeod | CC BY 4.0 | incompetech.com |
| March of the Spoons | Kevin MacLeod | CC BY 4.0 | incompetech.com |
| Quirky Jazz | Spring Spring | CC0（也可选 OGA-BY 3.0） | opengameart.org/content/quirky-jazz |

用 Kevin MacLeod 的曲子必须署名，现成文字在 `CREDITS.md`，换曲子时改曲名。
