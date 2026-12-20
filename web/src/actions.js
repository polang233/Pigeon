// 动作注册表。页面里能点、能输入的东西都写成 data-action="名字"，参数放在别的 data-* 上（data-id、data-dev……）。
// document 上只挂一个 click / dblclick / input / change / keydown 监听，按 data-action 找到处理函数再调它。
//   register('名字', ({ el, d, e, type, value }) => …)            只响应点击
//   register('名字', fn, 'input')、register('名字', fn, 'click', 'dblclick')   指定响应哪些事件
// 表单控件（输入框、下拉框）上的动作不响应点击，只响应注册的 input / change / keydown。
// 点到没注册的动作会走 setFallback 的处理（演示里说“还没接功能”）。
// 不跟某个元素绑定的全局按键（Esc、方向键）用 onKey(fn) 注册，fn 返回 true 表示处理过了。

const REG = new Map();
const KEYS = [];
let fallback = null;

export function register(name, fn, ...types) {
  if (REG.has(name)) console.warn('动作重名了：' + name);
  REG.set(name, { fn, types: types.length ? types : ['click'] });
}
export const registerAll = map => Object.entries(map).forEach(([name, v]) => (Array.isArray(v) ? register(name, ...v) : register(name, v)));
export const setFallback = fn => { fallback = fn; };
export const onKey = fn => { KEYS.push(fn); };
// 连点保护：处理函数返回 Promise（应用里的写操作）时，结果回来前同一把锁上的再点直接忽略。
// 锁在入口同步加上，不靠异步重画出来的 disabled；按钮当下置灰（disabled + aria-busy），成功失败都解锁。
// key 默认是动作名加 data-id / dev / path / k（每台设备、每个开关各一把），也可以传固定字符串或函数。
const BUSY = new Set();
export const busy = k => BUSY.has(k);
const keyFor = (name, d = {}) => [name, d.id ?? d.dev ?? d.path ?? d.k ?? ''].join(':');
export function guard(fn, key) {
  return a => {
    const k = typeof key === 'function' ? key(a) : key ?? keyFor(a?.el?.dataset?.action, a?.d);
    if (BUSY.has(k)) return;
    const r = fn(a);
    if (!r || typeof r.then !== 'function') return r;
    BUSY.add(k);
    // 只改原本能点的按钮；重画换掉了它（标记没了）就不再去动
    const el = a?.el, mark = el && 'disabled' in el && !el.disabled;
    if (mark) { el.disabled = true; el.setAttribute('aria-busy', 'true'); el.dataset.locked = '1'; }
    let freed = false;
    const done = () => {
      if (freed) return;
      freed = true;
      BUSY.delete(k);
      if (mark && el.dataset.locked) { delete el.dataset.locked; el.disabled = false; el.removeAttribute('aria-busy'); }
    };
    // 兜底：请求两分钟还没结果（比如远程刷新卡住）也放开，免得按钮永远点不动
    const stuck = setTimeout(done, 120000);
    r.then(() => { clearTimeout(stuck); done(); }, () => { clearTimeout(stuck); done(); });
    return r;
  };
}
// 冷却：同一把锁在 ms 毫秒内只认第一下（打开访达这类不回结果、连点会重复打开的）
export function cool(fn, ms = 800, key) {
  return guard(a => { const r = fn(a); return Promise.resolve(r).then(v => new Promise(ok => setTimeout(() => ok(v), ms))); }, key);
}
export const has = name => REG.has(name);
export const names = () => [...REG.keys()];

const FORM = /^(INPUT|SELECT|TEXTAREA)$/;
function run(type, e) {
  const el = e.target.closest?.('[data-action]');
  if (!el) return false;
  const name = el.dataset.action, h = REG.get(name);
  if (!h) {
    if (type === 'click' && fallback) { fallback(name, el, e); return true; }
    return false;
  }
  if (!h.types.includes(type)) return false;
  h.fn({ el, d: el.dataset, e, type, value: el.value });
  return true;
}

export function listen(root = document) {
  for (const type of ['click', 'dblclick', 'input', 'change']) {
    root.addEventListener(type, e => {
      // 点在输入框、下拉框上不算点了外面那层的按钮
      if (type === 'click' && FORM.test(e.target.tagName) && !e.target.dataset.action) return;
      run(type, e);
    });
  }
  root.addEventListener('keydown', e => {
    // 不是 <button> 却当按钮用的（role="button"，比如收起的设备卡片）：回车、空格也算点了它
    const rb = (e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[role="button"][data-action]') && e.target.tagName !== 'BUTTON';
    if (rb && REG.get(e.target.dataset.action)?.types.includes('click')) { e.preventDefault(); run('click', e); return; }
    if (run('keydown', e)) return;
    for (const fn of KEYS) if (fn(e)) return;
  });
}
