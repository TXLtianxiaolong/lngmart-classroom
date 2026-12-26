// 通用"生命感"层（三端共用）：克制的动效服务于"看清、记住、放心"。
// 注入动画样式 + 导出微交互助手。重要信息绝不滚走；数字滚动后停住；尊重 prefers-reduced-motion。
import { element } from '../ui.js';

const livingStyleText = `
@keyframes lv-float { 0%,100% { transform: translate(0,0); } 50% { transform: translate(28px,18px); } }
@keyframes lv-pulse { 0% { box-shadow: 0 0 0 0 rgba(32,86,220,.4); } 70% { box-shadow: 0 0 0 7px rgba(32,86,220,0); } 100% { box-shadow: 0 0 0 0 rgba(32,86,220,0); } }
@keyframes lv-pulse-green { 0% { box-shadow: 0 0 0 0 rgba(10,125,90,.4); } 70% { box-shadow: 0 0 0 7px rgba(10,125,90,0); } 100% { box-shadow: 0 0 0 0 rgba(10,125,90,0); } }
@keyframes lv-pulse-warn { 0% { box-shadow: 0 0 0 0 rgba(180,83,9,.4); } 70% { box-shadow: 0 0 0 7px rgba(180,83,9,0); } 100% { box-shadow: 0 0 0 0 rgba(180,83,9,0); } }
@keyframes lv-fade { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
@keyframes lv-pop { from { transform: scale(0); } to { transform: scale(1); } }
@keyframes lv-shimmer { to { background-position: -200% 0; } }
@keyframes lv-rip { to { transform: scale(4); opacity: 0; } }
@keyframes lv-spin { to { transform: rotate(360deg); } }
@keyframes lv-slidein { from { transform: translateX(120%); opacity: 0; } to { transform: translateX(0); opacity: 1; } }
@keyframes lv-slideout { to { transform: translateX(120%); opacity: 0; } }
@keyframes lv-bob { 0%,100% { transform: translateY(0) rotate(-2deg); } 50% { transform: translateY(-7px) rotate(2deg); } }
.lv-ambient { position: fixed; inset: 0; z-index: -1; overflow: hidden; pointer-events: none; }
.lv-ambient .blob { position: absolute; border-radius: 50%; filter: blur(70px); opacity: .38; animation: lv-float 30s ease-in-out infinite; }
.lv-ambient .b1 { width: 420px; height: 420px; background: var(--color-accent-soft); top: -140px; left: -100px; }
.lv-ambient .b2 { width: 360px; height: 360px; background: var(--color-success-surface); bottom: -140px; right: -120px; animation-delay: -15s; }
.lv-pd { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: currentColor; animation: lv-pulse 2s ease-in-out infinite; }
.lv-pd.green { animation-name: lv-pulse-green; }
.lv-pd.warn { animation-name: lv-pulse-warn; }
.lv-enter { opacity: 0; transform: translateY(10px); }
.lv-enter.lv-in { opacity: 1; transform: translateY(0); transition: opacity .4s ease, transform .4s ease; }
.lv-lift { transition: transform .22s ease, box-shadow .22s ease; }
.lv-lift:hover { transform: translateY(-3px); box-shadow: 0 12px 30px rgba(16,33,58,.1); }
.lv-skel { border-radius: 8px; background: linear-gradient(90deg,#eef1f6 25%,#f7f9fc 50%,#eef1f6 75%); background-size: 200% 100%; animation: lv-shimmer 1.4s infinite; }
.lv-spin { display: inline-block; width: 15px; height: 15px; border: 2px solid rgba(255,255,255,.4); border-top-color: #fff; border-radius: 50%; animation: lv-spin .7s linear infinite; vertical-align: -2px; }
.lv-spin.dark { border-color: rgba(32,86,220,.25); border-top-color: var(--color-accent); }
.lv-ripple { position: absolute; border-radius: 50%; background: rgba(255,255,255,.5); transform: scale(0); animation: lv-rip .6s ease-out; pointer-events: none; }
.lv-toasts { position: fixed; top: 20px; right: 20px; display: flex; flex-direction: column; gap: 10px; z-index: 9999; }
.lv-toast { background: var(--color-surface); border: 1px solid var(--color-border); border-left: 4px solid var(--color-success); border-radius: 12px; padding: 12px 16px; box-shadow: 0 10px 30px rgba(16,33,58,.16); font-size: 13px; font-weight: 600; display: flex; align-items: center; gap: 9px; animation: lv-slidein .35s cubic-bezier(.2,1.2,.4,1); min-width: 240px; max-width: 360px; }
.lv-toast.err { border-left-color: var(--color-danger); }
.lv-toast.out { animation: lv-slideout .3s forwards; }
.lv-drop { border: 1.5px dashed var(--color-border); border-radius: var(--radius-control); padding: 18px; text-align: center; background: var(--color-canvas); cursor: pointer; transition: .2s; }
.lv-drop.over { border-color: var(--color-accent); background: var(--color-accent-soft); transform: scale(1.01); }
.lv-drop .ic { font-size: 22px; }
.lv-drop .t { font-size: 13px; font-weight: 700; margin-top: 6px; }
.lv-drop .s { font-size: 12px; color: var(--color-muted); margin-top: 2px; }
.lv-thumbs { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.lv-thumb { width: 52px; height: 52px; border-radius: 9px; background: var(--color-accent-soft); border: 1px solid var(--color-border); display: grid; place-items: center; font-size: 18px; position: relative; overflow: hidden; animation: lv-pop .35s cubic-bezier(.2,1.4,.4,1); }
.lv-thumb img { width: 100%; height: 100%; object-fit: cover; }
.lv-thumb .x { position: absolute; top: -1px; right: -1px; width: 18px; height: 18px; border-radius: 0 0 0 8px; background: var(--color-danger); color: #fff; font-size: 11px; display: grid; place-items: center; cursor: pointer; }
.lv-bob { display: inline-block; animation: lv-bob 3s ease-in-out infinite; }
.lv-num { font-variant-numeric: tabular-nums; }
@media (prefers-reduced-motion: reduce) {
  .lv-ambient .blob, .lv-pd, .lv-bob, .lv-skel { animation: none !important; }
  .lv-enter { opacity: 1; transform: none; }
  .lv-lift:hover { transform: none; }
}
`;

export function livingStyles() {
  if (document.getElementById('lv-living-styles')) return;
  const style = element('style');
  style.id = 'lv-living-styles';
  style.textContent = livingStyleText;
  document.head.append(style);
}

export function ambient() {
  livingStyles();
  if (document.querySelector('.lv-ambient')) return;
  const wrap = element('div', undefined, 'lv-ambient');
  wrap.setAttribute('aria-hidden', 'true');
  wrap.append(element('div', undefined, 'blob b1'), element('div', undefined, 'blob b2'));
  document.body.prepend(wrap);
}

export function pulseDot(color = '') {
  const dot = element('span', undefined, 'lv-pd' + (color ? ' ' + color : ''));
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

const reduceMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function countUp(
  el,
  target,
  { duration = 1000, format = (n) => n.toLocaleString('en-US') } = {},
) {
  el.classList.add('lv-num');
  if (reduceMotion()) {
    el.textContent = format(target);
    return;
  }
  const t0 = performance.now();
  function step(t) {
    const p = Math.min(1, (t - t0) / duration);
    const e = 1 - Math.pow(1 - p, 3);
    el.textContent = format(Math.round(target * e));
    if (p < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

export function entrance(nodes, { stagger = 110, delay = 150 } = {}) {
  const list = [...nodes];
  list.forEach((n) => n.classList.add('lv-enter'));
  list.forEach((n, i) => setTimeout(() => n.classList.add('lv-in'), delay + i * stagger));
}

let toastWrap;
export function toast(message, type = 'ok') {
  livingStyles();
  if (!toastWrap) {
    toastWrap = element('div', undefined, 'lv-toasts');
    toastWrap.setAttribute('aria-live', 'polite');
    document.body.append(toastWrap);
  }
  const t = element('div', undefined, 'lv-toast' + (type === 'err' ? ' err' : ''));
  t.append(element('span', type === 'err' ? '⚠️' : '✅'), element('span', message));
  toastWrap.append(t);
  setTimeout(() => {
    t.classList.add('out');
    setTimeout(() => t.remove(), 320);
  }, 2800);
}

export function ripple(btn, event) {
  if (reduceMotion() || !event) return;
  const rect = btn.getBoundingClientRect();
  const s = Math.max(rect.width, rect.height);
  const r = element('span', undefined, 'lv-ripple');
  r.style.width = r.style.height = s + 'px';
  r.style.left = event.clientX - rect.left - s / 2 + 'px';
  r.style.top = event.clientY - rect.top - s / 2 + 'px';
  const pos = getComputedStyle(btn).position;
  if (pos === 'static') btn.style.position = 'relative';
  btn.style.overflow = 'hidden';
  btn.append(r);
  setTimeout(() => r.remove(), 620);
}

export async function withLoading(btn, fn, { label = '处理中…', event } = {}) {
  ripple(btn, event);
  const old = btn.innerHTML;
  const disabled = btn.disabled;
  btn.disabled = true;
  btn.innerHTML = '';
  btn.append(element('span', undefined, 'lv-spin'), document.createTextNode(' ' + label));
  try {
    return await fn();
  } finally {
    btn.innerHTML = old;
    btn.disabled = disabled;
  }
}

export function attachDropzone(drop, { onFiles, input } = {}) {
  ['dragenter', 'dragover'].forEach((e) =>
    drop.addEventListener(e, (ev) => {
      ev.preventDefault();
      drop.classList.add('over');
    }),
  );
  ['dragleave', 'drop'].forEach((e) =>
    drop.addEventListener(e, (ev) => {
      ev.preventDefault();
      drop.classList.remove('over');
      if (e === 'drop' && onFiles) onFiles([...(ev.dataTransfer?.files ?? [])]);
    }),
  );
  drop.addEventListener('click', () => input?.click());
}
