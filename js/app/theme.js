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
    // 3D "night globe": dark land with city lights, thin pale borders, haze at the horizon
    map: {
      bg: 0x030a1c, haze: 0x0f2c5e, glowIn: 0x0b1d48, grid: 0x14285a, land: 0x0a1530, neighbour: 0x0d1b3c, plate: 0x132a63,
      cityHot: 0xfff0c8, cityDim: 0xc7a066, edge: 0x50678f, nbEdge: 0xa9bddd, zoneEdge: 0x6fe3ff,
      sky: 0xa8b4ff, ground: 0x030a1c, hemi: 0.9, sun: 1.2, emissive: 0.12, bloom: 0.6, dust: 0x9fc0ff,
    },
  },
  light: {
    name: 'light',
    primary: '#14151c', secondary: '#5d6070', muted: '#8a8d9b', grid: 'rgba(16,24,40,0.07)', axis: 'rgba(16,24,40,0.18)',
    bg: '#ffffff', surface2: '#f4f5f8', tooltipBg: 'rgba(255,255,255,0.98)', tooltipBorder: 'rgba(16,24,40,0.10)', pin: '#3d4148',
    accent: '#3d63ff', price: '#3d63ff', negative: '#10b981',
    heatSeq: ['#f3f5ff', '#c3cdff', '#7b93ff', '#3d63ff', '#1b2a8f'],
    heatDiv: ['#1d5fb0', '#8fbaf0', '#f2f2f2', '#f6a77a', '#b4471d'],
    map: {
      bg: 0xeef1f8, glowIn: 0xffffff, grid: 0xd3dbec, land: 0xe3e8f2, neighbour: 0xd6def0, plate: 0x3d63ff,
      cityHot: 0x8793b0, cityDim: 0xc3cbdc, edge: 0xc3cbdb, nbEdge: 0x8fa0d0, zoneEdge: 0x3d63ff,
      sky: 0xffffff, ground: 0xc9d3e3, hemi: 1.6, sun: 1.6, emissive: 0.08, bloom: 0, dust: null,
    },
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
