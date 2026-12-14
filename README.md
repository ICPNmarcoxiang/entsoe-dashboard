# Wattlas

<img src="img/logo.svg" width="72" alt="Wattlas logo">

Europe's electricity, hour by hour: an atlas of prices, generation, demand and cross-border flows from the ENTSO-E Transparency Platform.

A static dashboard (GitHub Pages) for exploring and downloading European electricity data from the
[ENTSO-E Transparency Platform](https://transparency.entsoe.eu): generation by type, load and forecasts,
day-ahead prices, installed capacity, cross-border flows and schedules, net positions, hydro reservoirs and
imbalance prices, with hourly detail across days, weeks or months.

**Live site:** https://stephj997.github.io/entsoe-dashboard/

## What it does

- **Explorer**: stacked panels (generation mix, prices, load and residual load, cross-border net imports,
  wind and solar vs forecast, capacity factors, net position, forecast errors, reservoirs, imbalance) on one
  shared time axis. Hover shows the same hour in every panel; drag on any chart to zoom all of them
  (Ctrl + wheel also zooms, the slider under the last panel pans).
- **Units and resolution**: 15 min, hour, day, week, month; MW / GW (average power) or MWh / GWh / TWh
  (energy per interval). Times in the zone's local time, CET/CEST or UTC (DST days handled: 23/25-hour days).
- **Map** (flat, top-down, north up; dark land and thin borders, edges fading out): above the charts, the zone as a lit
  plate with a hub of light where thin glowing lines for the net flows with each neighbour meet (a comet travels in the
  flow direction; bright nodes on the neighbours), with flags. Hovering a country lights it up, runs a spark along its
  border and names it. Glass panels over the map show, for what the map shows, production by source (renewable vs
  fossil), production vs consumption with price and net imports, and the exchanges with neighbours.
  By default (Period) the map and its panels show the selected period's totals: energy summed, power and prices
  averaged. In the Hour view there is one shared hour: the map follows the pointer (or the pinned hour), and a blue line marks the map's hour
  on the time strip and on every chart. ▶ plays through the period (releasing any pin) and moves the charts along.
  Click a neighbour to open it. Phones get a lighter version (no bloom); "reduce motion" stops the animations.
- **Compare zones**: one metric (price, residual load, wind, renewable share, gas, net imports…) for up to
  8 zones, overlaid or one panel each, with a summary table.
- **Heatmap**: hour of day × day for any metric.
- **Events**: dunkelflaute finder (rolling wind/solar capacity factor below a threshold), extreme hours
  (prices, load, residual load, imports, renewable share) with context, negative-price runs. "Show" jumps the
  Explorer to the episode.
- **Statistics**: energy and share by type, capacity factors, capture prices and capture rates, base/peak/
  off-peak/load-weighted prices, negative hours, peak and minimum load and residual load.
- **Download**: Excel (an About sheet, a Series sheet listing every column with its unit, how many values are missing
  and min/mean/max/total, then one sheet per zone with real date cells and filters), wide CSV or long CSV; per-panel
  CSV/PNG too. Columns come in a fixed order (price, load, generation by type, exchanges, derived series). CSV files
  start with a UTF-8 BOM and use either `;` with decimal comma (Excel in Italian and most of Europe) or `,` with
  decimal point. A table shows which zones and years the daily copy holds, and where ENTSO-E has gaps.
  The daily copy goes back to January 2019; months with missing hours are fetched again weekly for 90 days, so late
  publications and corrections by the operators are picked up.

## How the data gets to the page

The ENTSO-E API sends no CORS headers, so a browser page cannot read it directly. Three routes:

1. **Live, through your relay** (any zone, any period): a tiny Cloudflare Worker (`worker/worker.js`)
   forwards requests to `web-api.tp.entsoe.eu`. You paste the relay URL and your API token in **Setup**;
   the token stays in your browser (session only unless you tick "remember") and is sent only to your relay.
2. **Daily snapshot** (GitHub Actions, `ENTSOE_API_KEY` secret), in two parts:
   - **Open, no token needed**: only items on ENTSO-E's *List of Data Available for Free Re-use*
     (CC BY 4.0): cross-border physical flows (12.1.G), imbalance prices (17.1.G), imbalance volumes (17.1.H).
     Borders excluded from that list (GB interconnectors BritNed, IFA, Nemo Link; MD, TR, UA) are dropped.
     The script refuses any other dataset in this part.
   - **Private, encrypted**: prices, load, generation, capacity, wind/solar forecasts, net positions and
     reservoirs (`privateDatasets`) are written **only** as AES-256-GCM ciphertext (`*.json.gz.enc`), with a
     key derived from the `SNAPSHOT_PASSPHRASE` secret (PBKDF2-SHA256, 600,000 iterations, random salt in the
     manifest). The files are public but unreadable without the passphrase; the dashboard asks for it in
     **Setup** and decrypts in the browser. Without the secret, these datasets are skipped. Changing the
     passphrase makes the next run discard and re-download them. Keep the passphrase to yourself: this data is
     for your own use (re-use rights for these items can't be sub-licensed).

   Everything lives on the `snapshot-data` branch, force-pushed each run, so the repository history doesn't grow.
   Besides the daily full run, a quick run every 2 hours refreshes the last 3 days only, so the site has
   near-live data with **no relay at all** (the page only talks to GitHub). Day-ahead prices are published
   once a day, so for prices this is as fresh as live.
3. **Local server, for networks that block Cloudflare** (`*.workers.dev`): `npm start` (Node 18+) serves the
   dashboard at `http://localhost:8787` and relays its live requests from your own computer straight to
   ENTSO-E (`scripts/local-relay.mjs`, no dependencies). Page and relay share one origin, so **Setup** fills
   the relay URL in by itself; just paste your token. It listens on 127.0.0.1 only. Behind a company proxy,
   start it with `NODE_USE_ENV_PROXY=1 npm start` (Node 22.21+/24, uses `HTTPS_PROXY`). The public site can
   also use it: set Relay URL to `http://localhost:8787` (Chrome/Edge/Firefox).

Loaded chunks (dataset × zone × month) are cached in the browser (IndexedDB). Settled months are reused;
recent ones are refreshed.

## Setup

### 1. Relay (Cloudflare Worker, free tier)

**Automatic (recommended):** create a Cloudflare API token with the *Edit Cloudflare Workers* template,
then add two repository secrets: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The
*Deploy Cloudflare relay* workflow deploys `worker/` (run it from the Actions tab; it also runs whenever
`worker/` changes). The relay URL appears in the workflow log.

**By hand:**

Dashboard route: Cloudflare → *Workers & Pages* → *Create* → *Worker* → name `entsoe-relay` → *Deploy* →
*Edit code* → paste `worker/worker.js` → *Deploy*. Then *Settings → Variables and secrets* → add
`ALLOWED_ORIGINS` = `https://stephj997.github.io`.
CLI route: `npx wrangler deploy` (uses `wrangler.toml` at the repository root).

**Connected to Git (current setup):** the Worker `entsoe-relay` is linked to this repository through Cloudflare
Workers Builds, so every push to `main` redeploys the relay using the root `wrangler.toml`. Don't remove that file:
without it, Cloudflare would publish the repository as a static site instead of the relay.

Open the site → **Setup** → paste `https://entsoe-relay.<your-subdomain>.workers.dev` and your token →
*Test connection* → *Save*.

### 2. Snapshot (optional but recommended)

Repository → *Settings → Secrets and variables → Actions* → *New repository secret*:
`ENTSOE_API_KEY` = your token, and optionally `SNAPSHOT_PASSPHRASE` = a long passphrase (at least 12
characters; a few random words is good) for the private, encrypted part. Then *Actions → Snapshot data & deploy site → Run workflow*.
The first run backfills from `from` in `snapshot.config.json` (newest first, 45 minutes per run;
later daily runs continue and keep the recent month fresh).

## Datasets

| id | ENTSO-E item | API document |
|---|---|---|
| `gen` | Actual generation per production type (16.1.B&C) | A75 / A16 |
| `load` | Actual total load (6.1.A) and day-ahead forecast (6.1.B) | A65 / A16, A01 |
| `price` | Day-ahead prices (12.1.D) | A44 (sequence 1 for DE-LU/AT; DE-AT-LU before Oct 2018) |
| `cap` | Installed capacity per production type (14.1.A) | A68 / A33 |
| `wsf` | Wind and solar day-ahead forecast (14.1.D) | A69 / A01 |
| `flows` | Physical cross-border flows, all borders (12.1.G) | A11 |
| `sched` | Scheduled commercial exchanges, total (12.1.F) | A09 / A05 |
| `netpos` | Net position, day-ahead (12.1.E) | A25 / B09 |
| `hydro` | Reservoir filling, weekly (16.1.D) | A72 / A16 |
| `imb` | Imbalance prices (17.1.G) | A85 (zip) |
| `imbvol` | Imbalance volumes (17.1.H) | A86 (zip) |

Parsing follows the conventions of [entsoe-py](https://github.com/EnergieID/entsoe-py): A03 curves repeat
the last value for missing positions; 15-minute SDAC prices are preferred from 1 Oct 2025; storage pumping
is shown as negative generation; net position is + export. Derived series: residual load
(load − wind − solar), net imports per border (+ import), renewable share, capacity factors, forecast errors.

## Development

No build step: plain ES modules, ECharts and SheetJS from jsDelivr, `vendor/fflate.js` for zip/gzip.

```
node tests/run.mjs                      # parser, resampling, analysis and crypto tests
sh tests/snapshot_test.sh               # snapshot script end to end, mocked API (open vs encrypted)
ENTSOE_API_KEY=... node scripts/snapshot.mjs
npm start                               # site + local relay at http://localhost:8787
```

Zone and country shapes (`geo/zones.geojson`) come from OpenStreetMap: the
[geo-maps countries-land-1km](https://github.com/simonepri/geo-maps) borders, © OpenStreetMap contributors, under the
[ODbL](https://opendatacommons.org/licenses/odbl/1.0/). `scripts/build_world_osm.py` cuts the countries split into
several bidding zones (IT, DK, NO, SE, GB/Northern Ireland, RU/Kaliningrad) along the earlier zone shapes (first built from
[Natural Earth](https://www.naturalearthdata.com) by `scripts/build_zones.py`), then mapshaper simplifies the result (shared borders kept shared) and `scripts/smooth_topo.py` writes the GeoJSON. The map is drawn with
three.js from jsDelivr. Flags in `vendor/flags/` come from [flag-icons](https://github.com/lipis/flag-icons) (MIT, see
`vendor/flags/LICENSE`).

Ideas taken from: entsoe-py (chunking, quirks), python-entsoe (namespaced datasets), entsoe-api-client
(JS/zip handling), Transparency++ (forecast errors, data quality), Energy-Charts (fuel colours and stack order).

## Data licence

Source: ENTSO-E Transparency Platform (transparency.entsoe.eu). Items on ENTSO-E's *List of Data Available
for Free Re-use* (version of 18 October 2023, under the Terms of Use in force from 1 November 2023) are
CC BY 4.0: credit ENTSO-E and say that values were aggregated or derived. Other items, including day-ahead
prices (12.1.D, owned by the power exchanges), actual load (6.1.A), generation per type (16.1.B&C),
installed capacity (14.1.A) and reservoir filling (16.1.D), are not on that list. This repository never
republishes them in readable form: each user fetches them live with their own API token, and the owner's
private snapshot of them is encrypted. Check the current
list on the Transparency Platform before publishing figures made with them.
