// A two-month calendar for picking a start and an end day (click the first day, then the last).
// Dates are ISO 'YYYY-MM-DD' strings in UTC, like the rest of the app.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DOW = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const DAY = 86400000;
const iso = t => new Date(t).toISOString().slice(0, 10);
const parse = s => Date.parse(s + 'T00:00:00Z');
const fmt = s => new Date(parse(s)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

let pop = null;

export const rangePickerOpen = () => !!pop?.classList.contains('on');

/**
 * Open the calendar under `anchor`.
 * @param {HTMLElement} anchor
 * @param {{from: string, to: string, min: string, max: string, onPick: (from: string, to: string) => void, onClose?: () => void}} o
 */
export function openRangePicker(anchor, o) {
  if (rangePickerOpen()) { close(); return; }
  pop ??= Object.assign(document.createElement('div'), { className: 'rp-pop', role: 'dialog', ariaLabel: 'Choose the period' });
  if (!pop.isConnected) document.body.appendChild(pop);
  let a = o.from; let b = o.to; let hover = null; let picking = false; // picking: start chosen, waiting for the end
  const end = new Date(parse(o.to));
  let view = Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 1, 1); // left month: the one before the end

  const month = m0 => {
    const d = new Date(m0); const y = d.getUTCFullYear(); const m = d.getUTCMonth();
    const lead = (new Date(Date.UTC(y, m, 1)).getUTCDay() + 6) % 7; const n = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const lo = picking && hover ? (hover < a ? hover : a) : a; const hi = picking ? (hover && hover > a ? hover : a) : b;
    let cells = '<i></i>'.repeat(lead);
    for (let k = 1; k <= n; k++) {
      const s = iso(Date.UTC(y, m, k));
      const off = s < o.min || s > o.max;
      const cls = [off && 'off', s > lo && s < hi && 'in', s === lo && 'lo', s === hi && 'hi', s === iso(Date.now()) && 'today'].filter(Boolean).join(' ');
      cells += `<button type="button" data-d="${s}" class="${cls}"${off ? ' disabled' : ''}>${k}</button>`;
    }
    return `<div class="rp-month"><div class="rp-mt">${MONTHS[m]} ${y}</div><div class="rp-grid">${DOW.map(w => `<span>${w}</span>`).join('')}${cells}</div></div>`;
  };
  const nDays = (x, y) => Math.round((parse(y) - parse(x)) / DAY) + 1;
  const draw = () => {
    const next = new Date(view); next.setUTCMonth(next.getUTCMonth() + 1);
    const lastM = new Date(next); lastM.setUTCMonth(lastM.getUTCMonth() + 1);
    const canPrev = iso(view - DAY) >= o.min; const canNext = iso(lastM.getTime()) <= o.max;
    const sum = picking ? `<b>${fmt(a)}</b> → <span class="rp-hint">pick the last day</span>` : `<b>${fmt(a)}</b> → <b>${fmt(b)}</b> <span class="rp-n">${nDays(a, b)} day${nDays(a, b) === 1 ? '' : 's'}</span>`;
    pop.innerHTML = `<div class="rp-head"><button type="button" class="rp-nav" data-nav="-1" aria-label="Previous month"${canPrev ? '' : ' disabled'}>◀</button><span class="rp-step">${picking ? 'Now the last day' : 'Click the first day'}</span><button type="button" class="rp-nav" data-nav="1" aria-label="Next month"${canNext ? '' : ' disabled'}>▶</button></div>
      <div class="rp-months">${month(view)}${month(next.getTime())}</div>
      <div class="rp-foot"><span class="rp-sum">${sum}</span><button type="button" class="rp-cancel">Cancel</button><button type="button" class="rp-ok primary"${picking ? ' disabled' : ''}>Show</button></div>`;
  };
  const place = () => {
    const r = anchor.getBoundingClientRect(); const w = pop.offsetWidth; const h = pop.offsetHeight;
    const left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
    const top = r.bottom + 8 + h < innerHeight ? r.bottom + 8 : Math.max(8, r.top - h - 8);
    pop.style.left = `${left}px`; pop.style.top = `${top}px`;
  };
  const close = () => {
    pop.classList.remove('on'); anchor.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', key, true);
    o.onClose?.();
  };
  const outside = e => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); };
  const key = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };

  pop.onclick = e => {
    const t = e.target.closest('button'); if (!t || t.disabled) return;
    if (t.dataset.nav) { const d = new Date(view); d.setUTCMonth(d.getUTCMonth() + Number(t.dataset.nav)); view = d.getTime(); draw(); return; }
    if (t.dataset.d) {
      const s = t.dataset.d;
      if (!picking || s < a) { a = s; b = s; picking = true; } else { b = s; picking = false; }
      hover = null; draw(); return;
    }
    if (t.classList.contains('rp-cancel')) close();
    if (t.classList.contains('rp-ok')) { close(); if (a !== o.from || b !== o.to) o.onPick(a, b); }
  };
  pop.onpointerover = e => {
    if (!picking) return;
    const d = e.target.closest('button[data-d]')?.dataset.d ?? null;
    if (d === hover) return;
    hover = d;
    // repaint only the range classes, so the hover stays light
    const lo = hover && hover < a ? hover : a; const hi = hover && hover > a ? hover : a;
    for (const c of pop.querySelectorAll('button[data-d]')) {
      const s = c.dataset.d;
      c.classList.toggle('in', s > lo && s < hi); c.classList.toggle('lo', s === lo); c.classList.toggle('hi', s === hi);
    }
  };
  draw();
  pop.classList.add('on'); anchor.setAttribute('aria-expanded', 'true');
  place();
  document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', key, true);
}
