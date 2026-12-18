// 频道卡片只在用户展开时生成长正文。按钮和验收、放行等操作互相独立。
import { html, bool } from '../html.js';
import { t } from '../i18n.js';
import { icon } from '../icons.js';
import { mdPreview } from '../core/md.js';

export function sectionHTML(expanded, id, section, label, summary, content) {
  const key = id + ':' + section;
  const open = expanded.has(key);
  const action = t(open ? 'common.collapse' : 'chan.reply.expandAll');
  return html`<section class="msg-section" id="section-${key}">
    <button type="button" class="msg-toggle" data-action="msg-section" data-k="${key}"
      aria-expanded="${bool(open)}" aria-controls="content-${key}">
      <b>${label}</b><span class="ell">${open ? '' : mdPreview(summary,96)}</span>
      <span class="msg-toggle-end">${action}${icon('down')}</span>
    </button>
    <div class="msg-section-body" id="content-${key}" ${open ? '' : 'hidden'}>${open ? content() : ''}</div>
  </section>`;
}

// 过程、回信等延迟载入不能把用户刚点开的内容推离视口。新消息到达仍按原规则跟随。
export function followBottom(near, before, after, changed) {
  if (!near || before === after) return false;
  return !changed?.size || [...changed].some(k => !['FULL','TRAIL','OUTS'].includes(k));
}
