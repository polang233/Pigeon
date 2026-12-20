// 试画编号由应用生成，页面不保存一次性指令、图片或用户原话。
export const validTrialId = id => typeof id === 'string' && /^pg-pic[0-9a-f]{16}$/.test(id);

export function trialState(st, trial, now = Date.now()) {
  if (!validTrialId(trial?.id)) return 'idle';
  const task = st.T.find(x => x.id === trial.id && x.via === 'run');
  if (!task) return trial.until > now ? 'waiting' : 'expired';
  if (['stopped','failed','refused','lost'].includes(task.state)) return 'failed';
  if (task.state !== 'home') return 'running';
  if (trial.proof?.state === 'ready') {
    return Array.isArray(trial.proof.images) && trial.proof.images.some(usableImage) ? 'ready' : 'invalid';
  }
  return ['invalid','unavailable','missing'].includes(trial.proof?.state) ? trial.proof.state : 'returned';
}

export function usableImage(x) {
  return Number.isInteger(x?.width) && Number.isInteger(x?.height) && x.width > 0 && x.height > 0 &&
    typeof x.thumbnail === 'string' && x.thumbnail.length <= 512 * 1024 &&
    /^data:image\/jpeg;base64,[a-z0-9+/]+=*$/i.test(x.thumbnail);
}

export function trialOf(st, current) {
  if (validTrialId(current?.id)) return current;
  // 只恢复本程序发出的标准化试画。重启后必须重新读文件，不能缓存上次的成功状态。
  const last = st.T.filter(t => t.imageCheck && t.via === 'run' && validTrialId(t.id))
    .sort((a,b) => b.created - a.created)[0];
  return last ? { id:last.id } : null;
}
