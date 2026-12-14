// Browser-side data sources: IndexedDB cache, published snapshot, settings, loader factory.
import { gunzipSync, strFromU8 } from '../../vendor/fflate.js';
import { EntsoeClient, relayTransport } from '../core/client.js';
import { Loader } from '../core/loader.js';
import { unlock, decryptBytes } from '../core/crypto.js';

// ---------- IndexedDB chunk cache ----------
const DB = 'entsoe-explorer';
const STORE = 'chunks';
let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbp;
}
export const idbStore = {
  async get(key) {
    const d = await db();
    return new Promise((res, rej) => {
      const q = d.transaction(STORE).objectStore(STORE).get(key);
      q.onsuccess = () => res(q.result ?? null);
      q.onerror = () => rej(q.error);
    });
  },
  async put(key, value) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(STORE, 'readwrite');
      t.objectStore(STORE).put(value, key);
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
    });
  },
  async clear() {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(STORE, 'readwrite');
      t.objectStore(STORE).clear();
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
    });
  },
};

// ---------- Published snapshot (data/ folder of the site) ----------
export class Snapshot {
  constructor(base = 'data/') {
    this.base = base;
    this.manifest = null;
    this.key = null; // AES key for the private (encrypted) chunks, once unlocked
  }
  async init() {
    try {
      const r = await fetch(this.base + 'manifest.json', { cache: 'no-cache' });
      if (r.ok) this.manifest = await r.json();
    } catch { /* no snapshot */ }
    return this;
  }
  hasPrivate() { return !!this.manifest?.crypto && Object.keys(this.manifest.enc || {}).length > 0; }
  /** Try a passphrase; returns true when it opens the private snapshot. */
  async unlock(passphrase) {
    this.key = await unlock(passphrase, this.manifest?.crypto);
    return !!this.key;
  }
  isEncrypted(key) { return !!this.manifest?.enc?.[key]; }
  // Encrypted chunks count as available only once unlocked.
  has(key) { return !!this.manifest?.chunks?.[key] && (!this.isEncrypted(key) || !!this.key); }
  fetchedAt(key) { return this.manifest?.chunks?.[key] ?? 0; }
  isPartial(key) { return !!this.manifest?.partial?.[key]; }
  async get(key) {
    const enc = this.isEncrypted(key);
    if (enc && !this.key) return null;
    const r = await fetch(`${this.base}chunks/${key}.json.gz${enc ? '.enc' : ''}`);
    if (!r.ok) return null;
    let buf = new Uint8Array(await r.arrayBuffer());
    if (enc) buf = await decryptBytes(this.key, buf);
    const raw = buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf;
    return JSON.parse(strFromU8(raw));
  }
  summary() {
    if (!this.manifest) return null;
    const keys = Object.keys(this.manifest.chunks || {});
    const months = new Set(keys.map(k => k.split('/')[2]));
    const sorted = [...months].filter(m => m.length === 7).sort();
    const enc = Object.keys(this.manifest.enc || {}).length;
    return {
      generated: this.manifest.generated, areas: this.manifest.areas || [], datasets: this.manifest.datasets || [],
      privateDatasets: this.manifest.privateDatasets || [], chunks: keys.length, encrypted: enc, unlocked: !!this.key,
      first: sorted[0], last: sorted[sorted.length - 1],
    };
  }
}

// ---------- settings ----------
const LS = 'entsoe-explorer-settings';
export const CLOUD_RELAY = 'https://entsoe-relay.stefano-jiang97.workers.dev';
// Served by scripts/local-relay.mjs (npm start)? Then the page's own server is the relay.
const LOCAL_SERVER = typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && location.port === (globalThis.ENTSOE_LOCAL_PORT || '8787');
export const DEFAULT_RELAY = LOCAL_SERVER ? location.origin : CLOUD_RELAY;
export function loadSettings() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(LS) || '{}'); } catch { /* ignore */ }
  try { if (!s.token) s.token = sessionStorage.getItem(LS + '-token') || ''; } catch { /* ignore */ }
  try { if (!s.passphrase) s.passphrase = sessionStorage.getItem(LS + '-pass') || ''; } catch { /* ignore */ }
  const out = { relayUrl: '', token: '', passphrase: '', remember: false, mode: 'auto', ...s };
  if (!out.relayUrl || (LOCAL_SERVER && out.relayUrl === CLOUD_RELAY)) out.relayUrl = DEFAULT_RELAY;
  return out;
}
export function saveSettings(s) {
  const { token, passphrase, ...rest } = s;
  try {
    localStorage.setItem(LS, JSON.stringify(s.remember ? s : rest));
    sessionStorage.setItem(LS + '-token', token || '');
    sessionStorage.setItem(LS + '-pass', passphrase || '');
  } catch { /* storage unavailable */ }
}

export function makeLoader(settings, snapshot) {
  const live = settings.relayUrl && settings.token;
  const client = live ? new EntsoeClient(relayTransport(settings.relayUrl, settings.token), { concurrency: 4, perMinute: 300 }) : null;
  let store = idbStore;
  if (typeof indexedDB === 'undefined') store = null;
  return new Loader({ client, store, snapshot, mode: settings.mode });
}
