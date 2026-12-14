// Time helpers: ISO durations, ENTSO-E period strings, time-zone offsets, calendar buckets.

export const MIN = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;
export const STEP = 15 * MIN; // internal grid step

export function parseTime(s) {
  // ENTSO-E uses e.g. 2024-01-01T23:00Z
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new Error('Bad time ' + s);
  return t;
}

export function toPeriodString(ms) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
}

// Resolution → {ms} for fixed lengths, {months} for calendar lengths.
export function parseResolution(res) {
  const m = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(res || '');
  if (!m) throw new Error('Unknown resolution ' + res);
  const [, y, mo, d, h, mi, s] = m.map(x => (x ? Number(x) : 0));
  if (y || mo) return { months: y * 12 + mo, code: res };
  return { ms: ((d * 24 + h) * 60 + mi) * MIN + s * 1000, code: res };
}

// Add k calendar months to an ENTSO-E boundary (which sits at local midnight, i.e. 22:00/23:00 UTC).
export function addMonths(ms, k) {
  const shifted = new Date(ms + 12 * HOUR);
  const t = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + k, shifted.getUTCDate(), shifted.getUTCHours(), shifted.getUTCMinutes());
  return t - 12 * HOUR;
}

export function pointTime(start, res, i) {
  return res.ms ? start + i * res.ms : addMonths(start, i * res.months);
}

// ---- time-zone offsets (memoised per hour) ----
const fmtCache = new Map();
const offCache = new Map();

function formatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export function tzOffset(tz, ms) {
  if (!tz || tz === 'UTC') return 0;
  const hourKey = Math.floor(ms / HOUR);
  const key = tz + '|' + hourKey;
  let off = offCache.get(key);
  if (off === undefined) {
    const parts = {};
    for (const p of formatter(tz).formatToParts(new Date(hourKey * HOUR))) parts[p.type] = p.value;
    const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    off = asUtc - hourKey * HOUR;
    if (offCache.size > 400_000) offCache.clear();
    offCache.set(key, off);
  }
  return off;
}

// Convert a local wall-clock time (ms, as if UTC) in tz to a real UTC instant.
export function localToUtc(tz, localMs) {
  let guess = localMs - tzOffset(tz, localMs);
  guess = localMs - tzOffset(tz, guess);
  return guess;
}

// ---- calendar buckets on local wall-clock milliseconds ----
export const RESOLUTIONS = {
  '15min': { label: '15 min', approxHours: 0.25 },
  hour: { label: 'Hourly', approxHours: 1 },
  day: { label: 'Daily', approxHours: 24 },
  week: { label: 'Weekly', approxHours: 168 },
  month: { label: 'Monthly', approxHours: 730 },
  year: { label: 'Yearly', approxHours: 8760 },
};

export function bucketStart(localMs, res) {
  switch (res) {
    case '15min': return Math.floor(localMs / STEP) * STEP;
    case 'hour': return Math.floor(localMs / HOUR) * HOUR;
    case 'day': return Math.floor(localMs / DAY) * DAY;
    case 'week': {
      const day = Math.floor(localMs / DAY);
      const dow = (day + 3) % 7; // 0 = Monday
      return (day - dow) * DAY;
    }
    case 'month': {
      const d = new Date(localMs);
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    }
    case 'year': return Date.UTC(new Date(localMs).getUTCFullYear(), 0, 1);
    default: throw new Error('Unknown resolution ' + res);
  }
}

export function fmtLocal(localMs, res) {
  const d = new Date(localMs);
  const p = n => String(n).padStart(2, '0');
  const date = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
  if (res === 'month') return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}`;
  if (res === 'year') return String(d.getUTCFullYear());
  if (res === 'day' || res === 'week') return date;
  return `${date} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

// Calendar chunks (UTC-aligned) covering [start, end).
export function monthChunks(start, end) {
  const out = [];
  const s = new Date(start);
  let t = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), 1);
  while (t < end) {
    const d = new Date(t);
    const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    out.push({ id: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`, start: t, end: next });
    t = next;
  }
  return out;
}

export function yearChunks(start, end) {
  const out = [];
  for (let y = new Date(start).getUTCFullYear(); Date.UTC(y, 0, 1) < end; y++) {
    out.push({ id: String(y), start: Date.UTC(y, 0, 1), end: Date.UTC(y + 1, 0, 1) });
  }
  return out;
}

/** "30 Nov – 13 Dec 2026" (local ms, inclusive); the year is shown once when both ends share it. */
export function fmtRange(t0, t1) {
  const o = { day: 'numeric', month: 'short', timeZone: 'UTC' };
  const a = new Date(t0); const b = new Date(t1);
  const y = a.getUTCFullYear() === b.getUTCFullYear();
  const s0 = a.toLocaleDateString('en-GB', y ? o : { ...o, year: 'numeric' });
  const s1 = b.toLocaleDateString('en-GB', { ...o, year: 'numeric' });
  return s0 === s1 ? s1 : `${s0} – ${s1}`;
}
