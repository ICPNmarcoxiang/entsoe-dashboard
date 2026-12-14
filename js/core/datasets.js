// Dataset definitions: which API requests make up one chunk (dataset × area × month/year),
// and how the returned documents become named series.
import { areaCode, priceAreaKey, AREA_BY_KEY } from './areas.js';
import { parseTime, parseResolution, pointTime, toPeriodString, monthChunks, yearChunks, HOUR } from './time.js';
import { EntsoeError } from './client.js';
import { psrName } from './psr.js';

// SDAC moved from 60- to 15-minute MTU on 1 Oct 2025 (CET).
const SDAC_15MIN = Date.UTC(2025, 8, 30, 22);

/** Convert one TimeSeries into compact segments {s, r, v}, clipped to the chunk. */
export function segmentsOf(ts, valueKey, chunk, { transform } = {}) {
  const curve = ts.fields.curveType || 'A01';
  const out = [];
  for (const p of ts.periods) {
    if (!p.start || !p.resolution) continue;
    const start = parseTime(p.start);
    const end = parseTime(p.end);
    const res = parseResolution(p.resolution);
    let n = 0;
    if (res.ms) n = Math.round((end - start) / res.ms);
    else while (pointTime(start, res, n) < end - HOUR) n++;
    if (n <= 0) continue;
    const vals = new Array(n).fill(null);
    for (const pt of p.points) {
      const pos = parseInt(pt.position, 10);
      const raw = pt[valueKey];
      if (!(pos >= 1 && pos <= n) || raw === undefined || raw === '') continue;
      let v = parseFloat(String(raw).replace(',', ''));
      if (Number.isNaN(v)) continue;
      if (transform) v = transform(v, pt, res);
      vals[pos - 1] = v;
    }
    if (curve === 'A03') {
      // A03 "variable sized block": a missing position repeats the previous value
      for (let i = 1; i < n; i++) if (vals[i] === null) vals[i] = vals[i - 1];
    }
    // clip fixed-resolution segments to the chunk boundaries
    let i0 = 0;
    let i1 = n;
    if (res.ms) {
      i0 = Math.max(0, Math.ceil((chunk.start - start) / res.ms));
      i1 = Math.min(n, Math.ceil((chunk.end - start) / res.ms));
    }
    if (i1 <= i0) continue;
    out.push({ s: pointTime(start, res, i0), r: res.code, v: vals.slice(i0, i1) });
  }
  return out;
}

function addSeries(map, id, info, segs) {
  if (!segs.length) return;
  const cur = map.get(id);
  if (cur) cur.segs.push(...segs);
  else map.set(id, { id, ...info, segs: [...segs] });
}

function unitOf(ts, fallback) {
  const u = ts.fields['quantity_Measure_Unit.name'] || ts.fields['price_Measure_Unit.name'];
  const map = { MAW: 'MW', MWH: 'MWh', KWH: 'kWh' };
  return map[u] ?? u ?? fallback;
}

const periodParams = chunk => ({ periodStart: toPeriodString(chunk.start), periodEnd: toPeriodString(chunk.end) });

/** Map a neighbour/area key to the EIC code valid for the chunk (DE-LU vs DE-AT-LU). */
function zoneCodeAt(key, chunkStart) {
  if (key === 'DE_LU' && chunkStart < SPLIT_DE) return areaCode('DE_AT_LU');
  return areaCode(key);
}
const SPLIT_DE = Date.UTC(2018, 8, 30, 22);

export const DATASETS = {
  gen: {
    label: 'Actual generation per production type',
    article: '16.1.B&C', chunking: 'month',
    requests: (area, chunk) => [{ params: { documentType: 'A75', processType: 'A16', in_Domain: zoneCodeAt(area, chunk.start), ...periodParams(chunk) } }],
    parse(docs, req, chunk, map) {
      for (const d of docs) for (const ts of d.timeSeries) {
        const psr = ts.fields.psrType || 'B20';
        const cons = 'outBiddingZone_Domain.mRID' in ts.fields && !('inBiddingZone_Domain.mRID' in ts.fields);
        const id = cons ? `gen:${psr}:cons` : `gen:${psr}`;
        addSeries(map, id, { kind: 'power', unit: 'MW', label: psrName(psr) + (cons ? ' (consumption)' : '') },
          segmentsOf(ts, 'quantity', chunk, cons ? { transform: v => -Math.abs(v) } : {}));
      }
    },
  },

  load: {
    label: 'Total load: actual and day-ahead forecast',
    article: '6.1.A / 6.1.B', chunking: 'month',
    requests: (area, chunk) => [
      { tag: 'load', params: { documentType: 'A65', processType: 'A16', outBiddingZone_Domain: zoneCodeAt(area, chunk.start), ...periodParams(chunk) } },
      { tag: 'load:fcst', params: { documentType: 'A65', processType: 'A01', outBiddingZone_Domain: zoneCodeAt(area, chunk.start), ...periodParams(chunk) } },
    ],
    parse(docs, req, chunk, map) {
      const label = req.tag === 'load' ? 'Actual load' : 'Load forecast (day-ahead)';
      for (const d of docs) for (const ts of d.timeSeries) {
        addSeries(map, req.tag, { kind: 'power', unit: 'MW', label }, segmentsOf(ts, 'quantity', chunk));
      }
    },
  },

  price: {
    label: 'Day-ahead prices',
    article: '12.1.D', chunking: 'month',
    requests(area, chunk) {
      const pk = priceAreaKey(area, chunk.start);
      const params = {
        documentType: 'A44', in_Domain: areaCode(pk), out_Domain: areaCode(pk),
        'contract_MarketAgreement.type': 'A01', ...periodParams(chunk),
      };
      if (pk === 'DE_LU' || pk === 'AT') params['classificationSequence_AttributeInstanceComponent.position'] = '1';
      return [{ params, priceKey: pk }];
    },
    parse(docs, req, chunk, map) {
      const all = [];
      for (const d of docs) for (const ts of d.timeSeries) {
        const cur = ts.fields['currency_Unit.name'] || 'EUR';
        for (const seg of segmentsOf(ts, 'price.amount', chunk)) all.push({ seg, cur });
      }
      // Prefer the SDAC resolution (60 min before Oct 2025, 15 min after): write those last.
      const pref = s => {
        const ms = parseResolution(s.r).ms;
        return (s.s >= SDAC_15MIN ? ms === 15 * 60_000 : ms === HOUR) ? 1 : 0;
      };
      all.sort((a, b) => pref(a.seg) - pref(b.seg));
      if (all.length) {
        const unit = `${all[all.length - 1].cur}/MWh`;
        const lbl = req.priceKey !== req.area ? `Day-ahead price (${req.priceKey.replace('_', '-')})` : 'Day-ahead price';
        addSeries(map, 'price', { kind: 'price', unit, label: lbl }, all.map(x => x.seg));
      }
    },
  },

  cap: {
    label: 'Installed capacity per production type',
    article: '14.1.A', chunking: 'year',
    requests: (area, chunk) => [{ params: { documentType: 'A68', processType: 'A33', in_Domain: zoneCodeAt(area, chunk.start), ...periodParams(chunk) } }],
    parse(docs, req, chunk, map) {
      for (const d of docs) for (const ts of d.timeSeries) {
        const psr = ts.fields.psrType || 'B20';
        addSeries(map, `cap:${psr}`, { kind: 'capacity', unit: 'MW', label: psrName(psr) + ' capacity' }, segmentsOf(ts, 'quantity', chunk));
      }
    },
  },

  wsf: {
    label: 'Wind and solar day-ahead forecast',
    article: '14.1.D', chunking: 'month',
    requests: (area, chunk) => [{ params: { documentType: 'A69', processType: 'A01', in_Domain: zoneCodeAt(area, chunk.start), ...periodParams(chunk) } }],
    parse(docs, req, chunk, map) {
      for (const d of docs) for (const ts of d.timeSeries) {
        const psr = ts.fields.psrType || 'B20';
        addSeries(map, `wsf:${psr}`, { kind: 'power', unit: 'MW', label: psrName(psr) + ' forecast' }, segmentsOf(ts, 'quantity', chunk));
      }
    },
  },

  flows: {
    label: 'Cross-border physical flows (all borders)',
    article: '12.1.G', chunking: 'month', perBorder: true,
    requests(area, chunk) {
      // a country inside a larger bidding zone (e.g. DE in DE-LU) uses that zone's borders
      const self = AREA_BY_KEY[area]?.flowKey ?? area;
      const a = zoneCodeAt(self, chunk.start);
      return (AREA_BY_KEY[self]?.neighbours ?? []).flatMap(n => {
        const nc = zoneCodeAt(n, chunk.start);
        return [
          { tag: `flow:${n}>${area}`, params: { documentType: 'A11', out_Domain: nc, in_Domain: a, ...periodParams(chunk) } },
          { tag: `flow:${area}>${n}`, params: { documentType: 'A11', out_Domain: a, in_Domain: nc, ...periodParams(chunk) } },
        ];
      });
    },
    parse(docs, req, chunk, map) {
      const [from, to] = req.tag.slice(5).split('>');
      for (const d of docs) for (const ts of d.timeSeries) {
        addSeries(map, req.tag, { kind: 'power', unit: 'MW', label: `${from} → ${to}` }, segmentsOf(ts, 'quantity', chunk));
      }
    },
  },

  sched: {
    label: 'Scheduled commercial exchanges, total (all borders)',
    article: '12.1.F', chunking: 'month', perBorder: true,
    requests(area, chunk) {
      // a country inside a larger bidding zone (e.g. DE in DE-LU) uses that zone's borders
      const self = AREA_BY_KEY[area]?.flowKey ?? area;
      const a = zoneCodeAt(self, chunk.start);
      return (AREA_BY_KEY[self]?.neighbours ?? []).flatMap(n => {
        const nc = zoneCodeAt(n, chunk.start);
        return [
          { tag: `sched:${n}>${area}`, params: { documentType: 'A09', 'contract_MarketAgreement.Type': 'A05', out_Domain: nc, in_Domain: a, ...periodParams(chunk) } },
          { tag: `sched:${area}>${n}`, params: { documentType: 'A09', 'contract_MarketAgreement.Type': 'A05', out_Domain: a, in_Domain: nc, ...periodParams(chunk) } },
        ];
      });
    },
    parse(docs, req, chunk, map) {
      const [from, to] = req.tag.slice(6).split('>');
      for (const d of docs) for (const ts of d.timeSeries) {
        addSeries(map, req.tag, { kind: 'power', unit: 'MW', label: `${from} → ${to} (scheduled)` }, segmentsOf(ts, 'quantity', chunk));
      }
    },
  },

  netpos: {
    label: 'Net position, day-ahead (implicit allocation)',
    article: '12.1.E', chunking: 'month',
    requests: (area, chunk) => [{ params: {
      documentType: 'A25', businessType: 'B09', 'Contract_MarketAgreement.Type': 'A01',
      in_Domain: zoneCodeAt(area, chunk.start), out_Domain: zoneCodeAt(area, chunk.start), ...periodParams(chunk),
    } }],
    parse(docs, req, chunk, map) {
      for (const d of docs) for (const ts of d.timeSeries) {
        // Convention (as entsoe-py): out_Domain = a REGION code means import → negative.
        const imp = /REGION/.test(ts.fields['out_Domain.mRID'] || '');
        addSeries(map, 'netpos', { kind: 'power', unit: 'MW', label: 'Net position (+ export)' },
          segmentsOf(ts, 'quantity', chunk, { transform: v => (imp ? -1 : 1) * Math.abs(v) }));
      }
    },
  },

  hydro: {
    label: 'Hydro reservoir filling (weekly)',
    article: '16.1.D', chunking: 'year',
    requests: (area, chunk) => [{ params: { documentType: 'A72', processType: 'A16', in_Domain: zoneCodeAt(area, chunk.start), ...periodParams(chunk) } }],
    parse(docs, req, chunk, map) {
      for (const d of docs) for (const ts of d.timeSeries) {
        addSeries(map, 'hydro', { kind: 'level', unit: unitOf(ts, 'MWh'), label: 'Reservoir filling' }, segmentsOf(ts, 'quantity', chunk));
      }
    },
  },

  imb: {
    label: 'Imbalance prices',
    article: '17.1.G', chunking: 'month', zipped: true,
    requests: (area, chunk) => [{ params: { documentType: 'A85', controlArea_Domain: zoneCodeAt(area, chunk.start), ...periodParams(chunk) } }],
    parse(docs, req, chunk, map) {
      const names = { A04: 'long', A05: 'short' };
      for (const d of docs) for (const ts of d.timeSeries) {
        const cur = ts.fields['currency_Unit.name'] || 'EUR';
        // Split by price category (A04 long / A05 short); single-price areas have none.
        const cats = new Set();
        for (const p of ts.periods) for (const pt of p.points) for (const c of (pt['imbalance_Price.category*'] ?? [pt['imbalance_Price.category'] ?? ''])) cats.add(c);
        for (const c of cats) {
          const id = c && names[c] ? `imb:${names[c]}` : 'imb';
          const label = c && names[c] ? `Imbalance price (${names[c]})` : 'Imbalance price';
          const pick = pt => {
            const amts = pt['imbalance_Price.amount*'] ?? [pt['imbalance_Price.amount']];
            const cs = pt['imbalance_Price.category*'] ?? [pt['imbalance_Price.category'] ?? ''];
            const i = cs.indexOf(c);
            return i >= 0 ? amts[i] : (cats.size === 1 ? amts[0] : undefined);
          };
          const tsC = { fields: ts.fields, periods: ts.periods.map(p => ({ ...p, points: p.points.map(pt => ({ position: pt.position, v: pick(pt) })) })) };
          addSeries(map, id, { kind: 'price', unit: `${cur}/MWh`, label }, segmentsOf(tsC, 'v', chunk));
        }
      }
    },
  },

  imbvol: {
    label: 'Total imbalance volumes',
    article: '17.1.H', chunking: 'month', zipped: true,
    requests: (area, chunk) => [{ params: { documentType: 'A86', controlArea_Domain: zoneCodeAt(area, chunk.start), ...periodParams(chunk) } }],
    parse(docs, req, chunk, map) {
      for (const d of docs) for (const ts of d.timeSeries) {
        const dir = ts.fields['flowDirection.direction'];
        const sign = dir === 'A02' ? -1 : 1;
        // quantity is MWh per settlement period → convert to average MW
        addSeries(map, 'imbvol', { kind: 'power', unit: 'MW', label: 'Imbalance volume (+ surplus)' },
          segmentsOf(ts, 'quantity', chunk, { transform: (v, pt, res) => sign * v / ((res.ms || HOUR) / HOUR) }));
      }
    },
  },
};


export function chunksFor(dsId, start, end) {
  return DATASETS[dsId].chunking === 'year' ? yearChunks(start, end) : monthChunks(start, end);
}

export function chunkKey(dsId, area, chunkId) {
  return `${dsId}/${area}/${chunkId}`;
}

/**
 * Fetch and parse one chunk from the API. Per-border failures are collected as warnings.
 * @returns {{v:number, ds:string, area:string, chunk:object, fetched:number, series:Array, warnings:string[]}}
 */
export async function fetchChunk(client, dsId, area, chunk) {
  const ds = DATASETS[dsId];
  const map = new Map();
  const warnings = [];
  const reqs = ds.requests(area, chunk);
  await Promise.all(reqs.map(async req => {
    req.area = area;
    try {
      const docs = await client.query(req.params);
      ds.parse(docs, req, chunk, map);
    } catch (e) {
      if (e instanceof EntsoeError && (e.status === 401 || e.status === 403)) throw e;
      if (!ds.perBorder && !(e instanceof EntsoeError)) throw e;
      warnings.push(`${req.tag ?? dsId}: ${e.message}`);
      if (!ds.perBorder && reqs.length === 1) throw e;
    }
  }));
  return { v: 1, ds: dsId, area, chunk, fetched: Date.now(), series: [...map.values()], warnings };
}
