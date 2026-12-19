// node --test web/test 会在同一进程里依次载入多个文件。每个应用夹具只拥有自己那一轮的计时器和浏览器全局变量。
import test from 'node:test';

export default function liveCase(name, run) {
  return test(name, async t => {
    const keys = ['fetch', 'EventSource', 'document'];
    const saved = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
    const schedule = globalThis.setTimeout, timers = new Set();
    t.mock.method(globalThis, 'setInterval', () => 0);
    t.mock.method(globalThis, 'setTimeout', (...args) => {
      const timer = schedule(...args);
      timers.add(timer);
      return timer;
    });
    try { await run(t); }
    finally {
      // 已经触发过的句柄也可以安全清理。不让延迟的 dispatch、detect 请求进入下一组 fetch。
      for (const timer of timers) clearTimeout(timer);
      keys.forEach((key, i) => {
        if (saved[i]) Object.defineProperty(globalThis, key, saved[i]);
        else delete globalThis[key];
      });
    }
  });
}
