// Small SVG flags next to zone names (vendor/flags, from flag-icons, MIT licence).
const AVAILABLE = new Set('al at ba be bg by ch cy cz de dk ee es fi fr gb gb-nir gr hr hu ie is it lt lu lv md me mk mt nl no pl pt ro rs ru se si sk tr ua xk'.split(' '));
const SPECIAL = { NIE: 'gb-nir', IE_SEM: 'ie', UK: 'gb' };

/** Zone key (e.g. "IT_NORD", "DE_LU", "NO_2") → flag code, or '' when none. */
export function flagCode(key) {
  if (!key) return '';
  const c = SPECIAL[key] ?? key.split('_')[0].toLowerCase();
  return AVAILABLE.has(c) ? c : '';
}

export function flagUrl(key) {
  const c = flagCode(key);
  return c ? new URL(`../../vendor/flags/${c}.svg`, import.meta.url).href : '';
}

/** <img> tag (decorative: the zone name is always written next to it). */
export function flagImg(key, cls = 'flag') {
  const u = flagUrl(key);
  return u ? `<img class="${cls}" src="${u}" alt="" width="16" height="12" loading="lazy" decoding="async">` : '';
}
