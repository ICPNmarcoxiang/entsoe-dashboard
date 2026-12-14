// Loads datasets for one area and period into a Frame, chunk by chunk, from
// (1) memory, (2) the browser cache, (3) the published snapshot files, (4) the live API.
import { DATASETS, chunksFor, chunkKey, fetchChunk } from './datasets.js';
import { Frame } from './frame.js';
import { deriveAll } from './derive.js';
import { DAY } from './time.js';
import { AREA_BY_KEY, priceRefOf } from './areas.js';

// Series that are added up when a country is built from its bidding zones.
const SUMMABLE = /^(gen:B\d\d(:cons)?|load(:fcst)?|cap:B\d\d|wsf:B\d\d|netpos|hydro|imbvol)$/;

const SETTLED_AFTER = 5 * DAY; // data this long after a chunk ends is treated as final

export class Loader {
  /**
   * @param {object} o
   * @param {import('./client.js').EntsoeClient|null} o.client live API client (null = offline)
   * @param {{get(k):Promise<any>, put(k,v):Promise<void>}|null} o.store persistent cache
   * @param {{has(k):boolean, get(k):Promise<any>, fetchedAt(k):number}|null} o.snapshot static snapshot
   * @param {'auto'|'snapshot'|'live'} o.mode
   */
  constructor({ client = null, store = null, snapshot = null, mode = 'auto' } = {}) {
    this.client = client;
    this.store = store;
    this.snapshot = snapshot;
    this.mode = mode;
    this.mem = new Map();
    this.stats = { mem: 0, cache: 0, snapshot: 0, live: 0, failed: 0 };
    this.refresh = false; // true only while the person asked for the latest data (Update button)
  }

  fresh(entry, chunk, now = Date.now()) {
    if (!entry) return false;
    const settled = entry.fetched >= chunk.end + SETTLED_AFTER;
    if (settled) return true;
    const age = now - entry.fetched;
    return age < (chunk.end > now ? 60 * 60_000 : 12 * 60 * 60_000);
  }

  async getChunk(dsId, area, chunk) {
    const key = chunkKey(dsId, area, chunk.id);
    const live = this.mode !== 'snapshot' && this.client;
    // The API is asked only for chunks we have no copy of, or for out-of-date ones when the
    // person presses Update (this.refresh) or picked "Live only": saved copies are used as they are.
    const update = this.refresh || this.mode === 'live';
    const m = this.mem.get(key);
    if (m && (this.fresh(m, chunk) || !live || !update)) { this.stats.mem++; return m; }

    if (this.store && this.mode !== 'live') {
      const c = await this.store.get(key).catch(() => null);
      if (c && (this.fresh(c, chunk) || !live || !update)) { this.mem.set(key, c); this.stats.cache++; return c; }
    }
    if (this.snapshot && this.mode !== 'live' && this.snapshot.has(key)) {
      const fetchedAt = this.snapshot.fetchedAt(key);
      const partial = this.snapshot.isPartial?.(key);
      if (!live || !update || (fetchedAt >= chunk.end + SETTLED_AFTER && !partial)) {
        const s = await this.snapshot.get(key).catch(() => null);
        if (s) { this.mem.set(key, s); this.stats.snapshot++; return s; }
      }
    }
    if (!live) {
      // fall back to a stale snapshot if any
      if (this.snapshot?.has(key)) {
        const s = await this.snapshot.get(key).catch(() => null);
        if (s) { this.stats.snapshot++; return s; }
      }
      return null;
    }
    let data;
    try {
      data = await fetchChunk(this.client, dsId, area, chunk);
    } catch (e) {
      // Live failed (ENTSO-E or relay trouble): fall back to an older copy if there is one.
      if (e.status === 401 || e.status === 403) throw e;
      const stale = m
        ?? (this.store ? await this.store.get(key).catch(() => null) : null)
        ?? (this.snapshot?.has(key) ? await this.snapshot.get(key).catch(() => null) : null);
      if (stale) {
        this.stats.stale = (this.stats.stale || 0) + 1;
        return { ...stale, warnings: [...(stale.warnings || []), `${dsId} ${chunk.id}: live update failed (${e.message}); showing data fetched ${new Date(stale.fetched).toISOString().slice(0, 16).replace('T', ' ')} UTC`] };
      }
      throw e;
    }
    this.stats.live++;
    this.mem.set(key, data);
    if (this.store) await this.store.put(key, data).catch(() => {});
    return data;
  }

  /**
   * Load datasets for an area into a Frame.
   * @param {string} area
   * @param {string[]} dsIds
   * @param {number} start UTC ms
   * @param {number} end UTC ms
   * @param {(done:number,total:number,label:string)=>void} [onProgress]
   */
  async load(area, dsIds, start, end, onProgress) {
    const a = AREA_BY_KEY[area];
    if (a?.members) return this.loadComposite(a, dsIds, start, end, onProgress);
    const frame = new Frame(area, start, end);
    const priceZones = a?.priceZones;
    const ref = priceRefOf(area);
    const jobs = [];
    for (const ds of dsIds) {
      if (!DATASETS[ds]) continue;
      if (ds === 'price' && priceZones) {
        // country inside a larger market, or split into several zones: use the zones' prices
        for (const z of priceZones) for (const ch of chunksFor('price', start, end)) jobs.push({ ds, area: z, ch, priceZone: z });
      } else {
        for (const ch of chunksFor(ds, start, end)) jobs.push({ ds, area, ch });
      }
    }
    let done = 0;
    const missing = [];
    const errors = [];
    onProgress?.(0, jobs.length, '');
    await Promise.all(jobs.map(async job => {
      const { ds, ch } = job;
      try {
        const data = await this.getChunk(ds, job.area, ch);
        if (!data) missing.push(`${ds} ${job.area} ${ch.id}`);
        else if (job.priceZone) frame.addChunk(renamePrice(data, job.priceZone, job.priceZone === ref, priceZones.length > 1));
        else frame.addChunk(data);
      } catch (e) {
        this.stats.failed++;
        errors.push(`${DATASETS[ds].label}${job.priceZone ? ' ' + job.priceZone : ''} ${ch.id}: ${e.message}`);
        if (e.status === 401 || e.status === 403) throw e;
      } finally {
        done++;
        onProgress?.(done, jobs.length, `${ds} ${ch.id}`);
      }
    }));
    frame.loaded = [...dsIds];
    frame.missing = missing;
    frame.errors = errors;
    deriveAll(frame);
    return frame;
  }

  /** A country made of several bidding zones (DK, NO, SE): add the zones together. */
  async loadComposite(a, dsIds, start, end, onProgress) {
    const frame = new Frame(a.key, start, end);
    const members = new Set(a.members);
    const ref = priceRefOf(a.key);
    const memberDs = dsIds.filter(d => d !== 'price' && d !== 'imb');
    const parts = [];
    const total = a.members.length + (dsIds.includes('price') ? 1 : 0);
    let step = 0;
    const prog = () => onProgress?.(step, total, '');
    prog();
    for (const m of a.members) {
      const ds = [...memberDs, ...(m === ref && dsIds.includes('imb') ? ['imb'] : [])];
      if (ds.length) parts.push({ m, f: await this.load(m, ds, start, end) });
      step++; prog();
    }
    const add = (id, info, src) => {
      const c = frame.ensure(id, info);
      for (let i = 0; i < frame.n; i++) {
        const v = src[i];
        if (Number.isNaN(v)) continue;
        c.data[i] = (Number.isNaN(c.data[i]) ? 0 : c.data[i]) + v;
      }
    };
    for (const { m, f } of parts) {
      for (const [id, col] of f.cols) {
        if (SUMMABLE.test(id)) add(id, col, col.data);
        else if (m === ref && /^imb(:\w+)?$/.test(id)) frame.cols.set(id, { ...col, label: `${col.label} (${m.replace('_', '-')})` });
        else {
          const fm = /^(flow|sched):(.+)>(.+)$/.exec(id);
          if (!fm) continue;
          const [, kind, from, to] = fm;
          if (members.has(from) && members.has(to)) continue; // internal border
          if (members.has(to)) add(`${kind}:${from}>${a.key}`, { ...col, label: `${from} → ${a.key}` }, col.data);
          else if (members.has(from)) add(`${kind}:${a.key}>${to}`, { ...col, label: `${a.key} → ${to}` }, col.data);
        }
      }
      frame.warnings.push(...f.warnings);
    }
    const errors = parts.flatMap(p => p.f.errors || []);
    const missing = parts.flatMap(p => p.f.missing || []);
    if (dsIds.includes('price')) {
      for (const z of a.priceZones) {
        try {
          for (const ch of chunksFor('price', start, end)) {
            const data = await this.getChunk('price', z, ch);
            if (data) frame.addChunk(renamePrice(data, z, z === ref, true));
            else missing.push(`price ${z} ${ch.id}`);
          }
        } catch (e) {
          errors.push(`Day-ahead prices ${z}: ${e.message}`);
          if (e.status === 401 || e.status === 403) throw e;
        }
      }
      step++; prog();
    }
    frame.loaded = [...dsIds];
    frame.missing = missing;
    frame.errors = errors;
    deriveAll(frame);
    return frame;
  }
}

/** A zone's price chunk as seen from a country: 'price' for the reference zone, 'price:<zone>' per zone. */
function renamePrice(data, zone, isRef, multi) {
  const z = zone.replace('_', '-');
  const series = [];
  for (const s of data.series) {
    if (s.id !== 'price') continue;
    if (isRef) series.push({ ...s, label: `Day-ahead price (${z})` });
    if (multi) series.push({ ...s, id: `price:${zone}`, label: z });
  }
  return { ...data, series };
}
