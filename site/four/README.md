# Pigeon 官网（site/four）

静态站（Vite + TypeScript），中文在 `/`，英文在 `/en/`，托管在 Cloudflare Workers Static Assets，绑定域名 `https://pigeonai.dev`。

## 本地开发与构建

```bash
npm install
npm run dev      # 本地预览（4804 端口）
npm run build    # 生成英文页、类型检查并输出到 dist/
```

注意：`en/index.html` 由 `scripts/en.mjs` 从 `index.html` 自动生成，不要手改。改动 `index.html` 里的中文文案后，需要同步更新 `scripts/en.mjs` 里的对照表。

音效由 `npm run sfx` 合成到 `src/assets/sfx/`，不用外部采样。访客点过或按过键之后才加载，右上角可以关，选择记在浏览器里。

## 发布上线

首次发布需要先登录 Cloudflare（会打开浏览器授权，不保存密钥到仓库）：

```bash
npx wrangler login
```

之后每次更新官网，在 `site/four` 目录下运行一条命令即可重新构建并发布：

```bash
npm run deploy
```
