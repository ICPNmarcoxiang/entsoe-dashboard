// Custom drop-down lists in the site's style, on top of the native <select> (which stays the source of truth:
// the code keeps reading and writing select.value and listening to 'change').
// Groups as headings, an optional flag per option, a search box for long lists, keyboard friendly.
import { esc } from './format.js';
import { flagImg } from './flags.js';

const VALUE = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
const INDEX = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
let openDd = null;

document.addEventListener('pointerdown', e => { if (openDd && !openDd.wrap.contains(e.target)) openDd.close(); }, true);
window.addEventListener('resize', () => openDd?.close());

/**
 * @param sel  the <select>
 * @param o    { flags: true to show a flag before options whose value is a zone or country key,
 *               search: show a search box (default: more than 12 options) }
 */
export function enhanceSelect(sel, o = {}) {
  if (!sel || sel.dataset.dd) return;
  sel.dataset.dd = '1';
  const wrap = document.createElement('div');
  wrap.className = 'dd' + (o.flags ? ' dd-flags' : '');
  sel.parentNode.insertBefore(wrap, sel);
  wrap.appendChild(sel);
  sel.classList.add('dd-native');
  sel.tabIndex = -1;
  sel.setAttribute('aria-hidden', 'true');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'dd-btn';
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  const lab = sel.id && document.querySelector(`label[for="${sel.id}"]`);
  if (lab) { lab.htmlFor = ''; lab.onclick = () => btn.focus(); }
  btn.setAttribute('aria-label', sel.getAttribute('aria-label') || (lab ? lab.textContent.replace('?', '').trim() : sel.closest('label')?.firstChild?.textContent?.trim()) || '');
  wrap.appendChild(btn);
  const pop = document.createElement('div');
  pop.className = 'dd-pop';
  pop.hidden = true;
  wrap.appendChild(pop);

  const flag = v => (o.flags && /^[A-Z]{2}(_[A-Z0-9_]+)?$/.test(v) ? flagImg(v) : '');
  const refresh = () => {
    const opt = sel.options[sel.selectedIndex];
    const placeholder = !opt || opt.value === '';
    btn.innerHTML = `${opt ? flag(opt.value) : ''}<span class="dd-val${placeholder ? ' ph' : ''}">${esc(opt?.textContent ?? '')}</span><svg class="dd-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;
  };
  // programmatic changes (select.value = …) also update the button
  Object.defineProperty(sel, 'value', { get() { return VALUE.get.call(this); }, set(v) { VALUE.set.call(this, v); refresh(); }, configurable: true });
  Object.defineProperty(sel, 'selectedIndex', { get() { return INDEX.get.call(this); }, set(v) { INDEX.set.call(this, v); refresh(); }, configurable: true });
  sel.addEventListener('change', refresh);
  new MutationObserver(refresh).observe(sel, { childList: true, subtree: true, characterData: true });

  let items = []; let active = -1;
  const build = q => {
    const query = (q || '').trim().toLowerCase();
    let html = ''; items = [];
    const add = op => {
      if (op.value === '' && op.textContent.endsWith('…')) return; // the placeholder line ("Pick…")
      if (query && !(`${op.textContent} ${op.value}`.toLowerCase().includes(query))) return;
      const k = items.length; items.push(op);
      html += `<div class="dd-opt${op.selected ? ' sel' : ''}${op.disabled ? ' dis' : ''}" role="option" data-k="${k}" aria-selected="${op.selected}">${flag(op.value)}<span>${esc(op.textContent)}</span>${op.selected ? '<svg class="dd-check" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>' : ''}</div>`;
    };
    for (const ch of sel.children) {
      if (ch.tagName === 'OPTGROUP') {
        const before = items.length; const mark = html.length;
        html += `<div class="dd-grp">${esc(ch.label)}</div>`;
        [...ch.children].forEach(add);
        if (items.length === before) html = html.slice(0, mark); // empty after the search: no heading
      } else add(ch);
    }
    list.innerHTML = html || '<div class="dd-empty">Nothing matches</div>';
    active = items.findIndex(op => op.selected);
    if (active < 0 && query) active = 0;
    mark();
  };
  const useSearch = o.search ?? sel.options.length > 12;
  pop.innerHTML = `${useSearch ? '<div class="dd-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m20 20-4.8-4.8"/></svg><input type="text" placeholder="Search" aria-label="Search the list"></div>' : ''}<div class="dd-list" role="listbox"></div>`;
  const list = pop.querySelector('.dd-list');
  const input = pop.querySelector('input');
  const mark = () => {
    list.querySelectorAll('.dd-opt').forEach(el => el.classList.toggle('act', +el.dataset.k === active));
    list.querySelector('.dd-opt.act')?.scrollIntoView({ block: 'nearest' });
  };
  const pick = k => {
    const op = items[k]; if (!op || op.disabled) return;
    const changed = sel.value !== op.value;
    VALUE.set.call(sel, op.value);
    refresh();
    api.close(); btn.focus();
    if (changed) sel.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const api = {
    wrap,
    open() {
      if (openDd && openDd !== api) openDd.close();
      openDd = api;
      build('');
      if (input) input.value = '';
      pop.hidden = false;
      wrap.classList.add('open');
      btn.setAttribute('aria-expanded', 'true');
      // open upwards when there is no room below
      const r = btn.getBoundingClientRect();
      const below = innerHeight - r.bottom; const above = r.top;
      pop.classList.toggle('up', below < 280 && above > below);
      pop.style.maxHeight = `${Math.max(180, Math.min(420, (pop.classList.contains('up') ? above : below) - 16))}px`;
      (input ?? list).focus({ preventScroll: true });
      mark();
    },
    close() {
      if (pop.hidden) return;
      pop.hidden = true;
      wrap.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
      if (openDd === api) openDd = null;
    },
  };
  btn.onclick = () => (pop.hidden ? api.open() : api.close());
  btn.onkeydown = e => { if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); api.open(); } };
  list.tabIndex = -1;
  list.onclick = e => { const el = e.target.closest('.dd-opt'); if (el) pick(+el.dataset.k); };
  list.onmousemove = e => { const el = e.target.closest('.dd-opt'); if (el && +el.dataset.k !== active) { active = +el.dataset.k; mark(); } };
  input && (input.oninput = () => build(input.value));
  pop.onkeydown = e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(items.length - 1, active + 1); mark(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); mark(); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(active); }
    else if (e.key === 'Escape') { e.preventDefault(); api.close(); btn.focus(); }
    else if (e.key === 'Tab') api.close();
  };
  refresh();
  return api;
}

/** Is one of the custom lists open inside this element? */
export const ddOpenIn = el => !!(openDd && el.contains(openDd.wrap));
