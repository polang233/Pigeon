// 侧栏：各页面的导航，接入、分派规则、扩展归在 Agent 一组，组名只是标题（频道旁边挂等你的数量，接入旁边在连接检查还差几步时挂一个小红点），底下一行说数据从哪来：应用模式写连没连上，演示模式写明是示例。
// 选中的那一项底下是一块会滑的底（.nav-pill），换页时从上一项滑过去；按钮本身不画选中底色
import { html } from '../html.js';
import { t, tk, lazy } from '../i18n.js';
import { icon, Brand } from '../icons.js';
import { $, patch } from '../dom.js';
import { setupStatus } from '../core/setup.js';
import { openAbout, releaseIndicator } from './release.js';

// 频道页的 id 沿用 tasks（刘海、应用菜单都按这个名字翻页），图标换成聊天气泡
export const NAV = lazy([['stage', tk('nav.stage')], ['tasks', tk('nav.tasks')], ['conn', tk('nav.conn')], ['route', tk('nav.route')], ['ext', tk('nav.ext')]]);
const NAV_IC = { tasks: 'chan', ext: 'puzzle' };

// 点标志时从原来的轮廓起飞，在名称上方绕一小圈。不会触发派活或切页。
function brandFlight(button) {
  let active;
  button.addEventListener('click', () => {
    if (active) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const color = getComputedStyle(button).color;
      button.animate([{color:'var(--accent)'},{color}], {duration:500});
      return;
    }
    const sprite = Brand().pigeon('#268777','fly');
    const bird = document.createElement('i');
    bird.className = 'brand-flight';
    bird.setAttribute('aria-hidden','true');
    bird.style.backgroundImage = sprite.url;
    button.append(bird);
    button.classList.add('flying');
    const distance = Math.max(24,button.clientWidth - 15);
    const at = (progress,x,y,scale,flip=1) => ({
      offset:progress, transform:`translate(${x * distance}px, ${y}px) scale(${flip*scale}, ${scale})`,
    });
    active = bird.animate([
      at(0,0,0,.64),at(.09,0,3,.72),at(.3,.45,-11,1),at(.45,.95,-9,1.05),
      at(.51,1,-6,.94),at(.55,1,-6,.94,-1),at(.75,.44,-12,1,-1),
      at(.9,.02,-3,.85,-1),at(.95,0,1,.72),at(1,0,0,.65),
    ], {duration:1320,easing:'ease-in-out'});
    active.onfinish = active.oncancel = () => {
      bird.remove(); button.classList.remove('flying'); active = null;
    };
  });
}

export function mountNav(store) {
  brandFlight($('.side-top .brand'));
  const st = store.state;
  const pill = $('#nav .nav-pill');
  // 把滑块挪到选中的那一项上。第一次不带动画，免得一打开就从顶上滑下来
  let placed = false;
  const move = () => {
    const b = $('#nav .nav-items [aria-current="page"]');
    if (!b) { pill.style.opacity = '0'; return; }
    if (!placed) pill.style.transition = 'none';
    pill.style.cssText += `;opacity:1;width:${b.offsetWidth}px;height:${b.offsetHeight}px;transform:translate(${b.offsetLeft}px,${b.offsetTop}px)`;
    if (!placed) { void pill.offsetWidth; pill.style.transition = ''; placed = true; }
  };
  // 扩展页：应用要能切换 Claude 主题才显示（Windows 还没有）
  const draw = () => {
    const left = setupStatus(st).pending;
    const aria = (v, l) => (v === 'tasks' && st.Q.length ? t('nav.tasks.waiting', { name: l, n: st.Q.length }) : v === 'conn' && left ? t('nav.conn.pending', { name: l, n: left }) : l);
    const active = st.ui.guide?.open ? '' : st.ui.view;
    patch($('#nav .nav-items'), html`${NAV.filter(([v]) => v !== 'ext' || st.mode !== 'live' || st.SETUP?.capabilities?.claudeThemes).map(([v, l]) => html`${v === 'conn' ? html`<p class="nav-cap" aria-hidden="true">${t('nav.agents')}</p>` : ''}<button type="button" data-action="nav" data-v="${v}" data-side="1" data-tip-hidden="${l}" data-tip-side="right" aria-label="${aria(v, l)}" ${active === v ? html`aria-current="page"` : ''}>${icon(NAV_IC[v] || v)}<span>${l}</span>${v === 'tasks' && st.Q.length ? html`<i class="count num">${st.Q.length}</i>` : ''}${v === 'conn' && left ? html`<i class="ndot" aria-hidden="true"></i>` : ''}</button>`)}`);
    move();
  };
  const foot = () => {
    const p = $('#side-note');
    const full = st.mode === 'live' ? (st.link === false ? t('nav.foot.lost') : t('nav.foot.live'))
      : st.MPQ.state === 'live' ? t('nav.foot.demoMagpie') : t('nav.foot.demo');
    const short = st.mode === 'live' ? (st.link === false ? t('nav.foot.lostShort') : t('nav.foot.liveShort'))
      : st.MPQ.state === 'live' ? t('nav.foot.demoMagpieShort') : t('nav.foot.demoShort');
    p.dataset.tip = full;
    p.dataset.tipSide = 'right';
    patch(p, html`<i class="fdot" aria-hidden="true"></i><span>${short}</span>`);
    p.classList.toggle('warn', st.mode === 'live' && st.link === false);
  };
  store.on(['ui.view', 'ui.guide', 'Q', 'lang', 'SETUP', 'DEV', 'lead'], draw);
  // 窗口变窄时侧栏只剩图标，按钮大小变了，滑块跟着重新量
  addEventListener('resize', move);
  store.on(['SUB', 'link', 'lang'], foot);
  let update;
  const drawUpdate = () => {
    const label = releaseIndicator(st);
    if (!label) { update?.remove(); update = null; return; }
    if (!update) {
      update = document.createElement('button');
      update.type = 'button';
      update.className = 'ghost sm setbtn';
      update.dataset.tipSide = 'right';
      update.addEventListener('click', () => openAbout(store));
      $('#side-note').before(update);
    }
    update.dataset.tipHidden = label;
    update.setAttribute('aria-label', label);
    patch(update, html`${icon('ext')}<span>${label}</span><i class="ndot" aria-hidden="true"></i>`);
  };
  store.on(['ui.set.release', 'lang'], drawUpdate);
  draw(); foot(); drawUpdate();
}
