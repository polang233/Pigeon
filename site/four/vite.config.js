import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  server: { port: 4804, strictPort: true },
  preview: { port: 4804, strictPort: true },
  build: { rolldownOptions: { input: ['index.html', 'en/index.html'] } },
})
