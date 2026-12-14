// Dark (default) and light theme. CSS reads [data-theme] on <html>; charts and the 3D map read THEME.
const KEY = 'entsoe-theme';

const PALETTES = {
  dark: {
    name: 'dark',
    primary: '#eef0f6', secondary: '#9a9dad', muted: '#6b6f80', grid: 'rgba(255,255,255,0.06)', axis: 'rgba(255,255,255,0.14)',
    bg: '#111218', surface2: '#1a1b23', tooltipBg: 'rgba(22,23,31,0.96)', tooltipBorder: 'rgba(255,255,255,0.10)', pin: '#c9cdd8',
    accent: '#4f72ff', price: '#6f8cff', negative: '#3ddc97',
    heatSeq: ['#12142a', '#1f2f8f', '#3d63ff', '#9d8cff', '#ffd9a0'],
    heatDiv: ['#3d63ff', '#5b6fb8', '#24263a', '#c9734a', '#ff8a4c'],
    map: { land: 0x1b1d27, neighbour: 0x262c40, plate: 0x3d63ff, edge: 0x2c3244, nbEdge: 0x5568a0, sky: 0x9fb0ff, ground: 0x0a0b12, hemi: 1.1, sun: 1.5 },
  },
  light: {
    name: 'light',
    primary: '#14151c', secondary: '#5d6070', muted: '#8a8d9b', grid: 'rgba(16,24,40,0.07)', axis: 'rgba(16,24,40,0.18)',
    bg: '#ffffff', surface2: '#f4f5f8', tooltipBg: 'rgba(255,255,255,0.98)', tooltipBorder: 'rgba(16,24,40,0.10)', pin: '#3d4148',
    accent: '#3d63ff', price: '#3d63ff', negative: '#10b981',
    heatSeq: ['#f3f5ff', '#c3cdff', '#7b93ff', '#3d63ff', '#1b2a8f'],
    heatDiv: ['#1d5fb0', '#8fbaf0', '#f2f2f2', '#f6a77a', '#b4471d'],
    map: { land: 0xe6e9f1, neighbour: 0xd7def0, plate: 0x3d63ff, edge: 0xc5ccd8, nbEdge: 0x8fa0d0, sky: 0xffffff, ground: 0xc9d3e3, hemi: 1.6, sun: 1.6 },
  },
};

export const THEME = { ...PALETTES.dark };

export function currentTheme() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/** Apply a theme to the page and to THEME (charts must be re-rendered by the caller). */
export function setTheme(name, { save = true } = {}) {
  const t = PALETTES[name] ? name : 'dark';
  document.documentElement.dataset.theme = t;
  Object.assign(THEME, PALETTES[t]);
  if (save) { try { localStorage.setItem(KEY, t); } catch { /* private mode */ } }
  document.querySelectorAll('.theme-toggle [data-theme-set]').forEach(b => b.classList.toggle('active', b.dataset.themeSet === t));
  return t;
}

export function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch { /* ignore */ }
  return setTheme(saved || 'dark', { save: false });
}

/** "#rrggbb" + alpha → rgba() */
export function alpha(hex, a) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, c => c + c) : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
