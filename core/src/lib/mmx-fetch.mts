// 随 mmx 进程加载（NODE_OPTIONS --import，见 minimax.mjs）。
// 非流式请求要等整篇写完才有响应头，undici 默认等满 300 秒就断，mmx 的 --timeout 改不动它。
// 用 mmx 自带的 undici 取消这一层，总时限仍由 --timeout 和看护进程管。设了代理时 mmx 会换成自己的，不受影响。
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';

delete process.env.NODE_OPTIONS; // 只管 mmx 自己，它再起的进程不带
try {
  const { Agent, setGlobalDispatcher }: Pick<typeof import('undici-types'), 'Agent' | 'setGlobalDispatcher'> = createRequire(realpathSync(process.argv[1]))('undici');
  setGlobalDispatcher(new Agent({ headersTimeout: 0, bodyTimeout: 0 }));
} catch {}
