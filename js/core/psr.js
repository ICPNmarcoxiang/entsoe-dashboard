// Production types (MktPSRType) with display names, colours and stacking order (bottom → top).
export const PSR = {
  B14: { name: 'Nuclear', color: '#9c4fb8', order: 1, group: 'Nuclear' },
  B02: { name: 'Lignite', color: '#7a4b2a', order: 2, group: 'Coal' },
  B05: { name: 'Hard coal', color: '#767676', order: 3, group: 'Coal' },
  B03: { name: 'Coal-derived gas', color: '#8d6e63', order: 4, group: 'Coal' },
  B04: { name: 'Fossil gas', color: '#e8892b', order: 5, group: 'Gas' },
  B06: { name: 'Oil', color: '#a33a2f', order: 6, group: 'Oil' },
  B07: { name: 'Oil shale', color: '#6d3d5b', order: 7, group: 'Oil' },
  B08: { name: 'Peat', color: '#a1887f', order: 8, group: 'Other fossil' },
  B17: { name: 'Waste', color: '#8a8a3c', order: 9, group: 'Other' },
  B20: { name: 'Other', color: '#a6a6a6', order: 10, group: 'Other' },
  B01: { name: 'Biomass', color: '#2f7d32', order: 11, group: 'Bio' },
  B09: { name: 'Geothermal', color: '#c2571a', order: 12, group: 'Other RES' },
  B15: { name: 'Other renewable', color: '#9ccc65', order: 13, group: 'Other RES' },
  B13: { name: 'Marine', color: '#00838f', order: 14, group: 'Other RES' },
  B11: { name: 'Hydro run-of-river', color: '#5aa9e6', order: 15, group: 'Hydro' },
  B12: { name: 'Hydro reservoir', color: '#1f5fa8', order: 16, group: 'Hydro' },
  B10: { name: 'Pumped storage', color: '#3b7dd8', order: 17, group: 'Storage' },
  B25: { name: 'Energy storage', color: '#d94a8c', order: 18, group: 'Storage' },
  B18: { name: 'Wind offshore', color: '#16756b', order: 19, group: 'Wind' },
  B19: { name: 'Wind onshore', color: '#35b3a3', order: 20, group: 'Wind' },
  B16: { name: 'Solar', color: '#f2c12e', order: 21, group: 'Solar' },
};

export const WIND = ['B18', 'B19'];
export const SOLAR = ['B16'];
export const VRES = [...WIND, ...SOLAR];

export function psrName(code) {
  return PSR[code]?.name ?? code;
}

export function psrColor(code) {
  return PSR[code]?.color ?? '#888';
}

export function psrOrder(code) {
  return PSR[code]?.order ?? 99;
}

// Categorical palette for borders and zone comparisons (validated reference palette, fixed order).
// More than 8 entities fold into "Other".
export const PALETTE = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
export const OTHER_COLOR = '#9a9a9a';

// Coarser fuel groups for a less crowded stack.
export const GROUPS = {
  Nuclear: { color: '#9c4fb8', order: 1 },
  Coal: { color: '#8a7564', order: 2 },
  Gas: { color: '#e8892b', order: 3 },
  Oil: { color: '#a33a2f', order: 4 },
  'Other fossil': { color: '#a1887f', order: 5 },
  Other: { color: '#a6a6a6', order: 6 },
  Bio: { color: '#2f7d32', order: 7 },
  'Other RES': { color: '#9ccc65', order: 8 },
  Hydro: { color: '#2f6fbf', order: 9 },
  Storage: { color: '#d94a8c', order: 10 },
  Wind: { color: '#35b3a3', order: 11 },
  Solar: { color: '#f2c12e', order: 12 },
};
