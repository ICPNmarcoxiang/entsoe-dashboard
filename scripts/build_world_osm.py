#!/usr/bin/env python3
"""Rebuild geo/zones.geojson from OpenStreetMap country borders.

Source: geo-maps "countries-land-1km" (https://github.com/simonepri/geo-maps), built from OpenStreetMap data,
© OpenStreetMap contributors, licensed under the ODbL 1.0.

Countries split into several bidding zones (IT, NO, SE, DK, GB/NIE, RU/RU_KGD) are cut along the old zone shapes
(geo/zones.geojson before this rebuild): every piece of the OSM country goes to the zone it overlaps, and what no
old zone covers goes to the nearest zone, cell by cell. That keeps every border, coast and shared line from OSM.

  pip install shapely
  python3 scripts/build_world_osm.py OSM_map.geo.json OLD_zones.geojson OUT_raw.geojson
  npx mapshaper OUT_raw.geojson snap snap-interval=0.002 -clean gap-fill-area=20km2 -simplify 25% keep-shapes \
      -filter-islands min-area=4km2 -o topo.json format=topojson no-quantization
  python3 scripts/smooth_topo.py topo.json geo/zones.geojson 0 0   # OSM detail kept (0 = no smoothing passes)
"""
import json
import sys

from shapely.geometry import MultiPolygon, box, mapping, shape
from shapely.ops import unary_union
from shapely.strtree import STRtree
from shapely.validation import make_valid

OSM, OLD, OUT = sys.argv[1:4]

# ISO alpha-3 → the keys the site uses (alpha-2, or its own zone keys)
A3 = {
    'AFG': 'AF', 'ALA': 'AX', 'ALB': 'AL', 'DZA': 'DZ', 'ASM': 'AS', 'AND': 'AD', 'AGO': 'AO', 'AIA': 'AI', 'ATG': 'AG',
    'ARG': 'AR', 'ARM': 'AM', 'ABW': 'AW', 'AUS': 'AU', 'AUT': 'AT', 'AZE': 'AZ', 'BHS': 'BS', 'BHR': 'BH', 'BGD': 'BD',
    'BRB': 'BB', 'BLR': 'BY', 'BEL': 'BE', 'BLZ': 'BZ', 'BEN': 'BJ', 'BMU': 'BM', 'BTN': 'BT', 'BOL': 'BO', 'BES': 'BQ',
    'BIH': 'BA', 'BWA': 'BW', 'BVT': 'BV', 'BRA': 'BR', 'IOT': 'IO', 'BRN': 'BN', 'BGR': 'BG', 'BFA': 'BF', 'BDI': 'BI',
    'CPV': 'CV', 'KHM': 'KH', 'CMR': 'CM', 'CAN': 'CA', 'CYM': 'KY', 'CAF': 'CF', 'TCD': 'TD', 'CHL': 'CL', 'CHN': 'CN',
    'CXR': 'CX', 'CCK': 'CC', 'COL': 'CO', 'COM': 'KM', 'COG': 'CG', 'COD': 'CD', 'COK': 'CK', 'CRI': 'CR', 'CIV': 'CI',
    'HRV': 'HR', 'CUB': 'CU', 'CUW': 'CW', 'CYP': 'CY', 'CZE': 'CZ', 'DNK': 'DK', 'DJI': 'DJ', 'DMA': 'DM', 'DOM': 'DO',
    'ECU': 'EC', 'EGY': 'EG', 'SLV': 'SV', 'GNQ': 'GQ', 'ERI': 'ER', 'EST': 'EE', 'SWZ': 'SZ', 'ETH': 'ET', 'FLK': 'FK',
    'FRO': 'FO', 'FJI': 'FJ', 'FIN': 'FI', 'FRA': 'FR', 'GUF': 'GF', 'PYF': 'PF', 'ATF': 'TF', 'GAB': 'GA', 'GMB': 'GM',
    'GEO': 'GE', 'DEU': 'DE', 'GHA': 'GH', 'GIB': 'GI', 'GRC': 'GR', 'GRL': 'GL', 'GRD': 'GD', 'GLP': 'GP', 'GUM': 'GU',
    'GTM': 'GT', 'GGY': 'GG', 'GIN': 'GN', 'GNB': 'GW', 'GUY': 'GY', 'HTI': 'HT', 'HMD': 'HM', 'VAT': 'VA', 'HND': 'HN',
    'HKG': 'HK', 'HUN': 'HU', 'ISL': 'IS', 'IND': 'IN', 'IDN': 'ID', 'IRN': 'IR', 'IRQ': 'IQ', 'IRL': 'IE', 'IMN': 'IM',
    'ISR': 'IL', 'ITA': 'IT', 'JAM': 'JM', 'JPN': 'JP', 'JEY': 'JE', 'JOR': 'JO', 'KAZ': 'KZ', 'KEN': 'KE', 'KIR': 'KI',
    'PRK': 'KP', 'KOR': 'KR', 'KWT': 'KW', 'KGZ': 'KG', 'LAO': 'LA', 'LVA': 'LV', 'LBN': 'LB', 'LSO': 'LS', 'LBR': 'LR',
    'LBY': 'LY', 'LIE': 'LI', 'LTU': 'LT', 'LUX': 'LU', 'MAC': 'MO', 'MDG': 'MG', 'MWI': 'MW', 'MYS': 'MY', 'MDV': 'MV',
    'MLI': 'ML', 'MLT': 'MT', 'MHL': 'MH', 'MTQ': 'MQ', 'MRT': 'MR', 'MUS': 'MU', 'MYT': 'YT', 'MEX': 'MX', 'FSM': 'FM',
    'MDA': 'MD', 'MCO': 'MC', 'MNG': 'MN', 'MNE': 'ME', 'MSR': 'MS', 'MAR': 'MA', 'MOZ': 'MZ', 'MMR': 'MM', 'NAM': 'NA',
    'NRU': 'NR', 'NPL': 'NP', 'NLD': 'NL', 'NCL': 'NC', 'NZL': 'NZ', 'NIC': 'NI', 'NER': 'NE', 'NGA': 'NG', 'NIU': 'NU',
    'NFK': 'NF', 'MKD': 'MK', 'MNP': 'MP', 'NOR': 'NO', 'OMN': 'OM', 'PAK': 'PK', 'PLW': 'PW', 'PSE': 'PS', 'PAN': 'PA',
    'PNG': 'PG', 'PRY': 'PY', 'PER': 'PE', 'PHL': 'PH', 'PCN': 'PN', 'POL': 'PL', 'PRT': 'PT', 'PRI': 'PR', 'QAT': 'QA',
    'REU': 'RE', 'ROU': 'RO', 'RUS': 'RU', 'RWA': 'RW', 'BLM': 'BL', 'SHN': 'SH', 'KNA': 'KN', 'LCA': 'LC', 'MAF': 'MF',
    'SPM': 'PM', 'VCT': 'VC', 'WSM': 'WS', 'SMR': 'SM', 'STP': 'ST', 'SAU': 'SA', 'SEN': 'SN', 'SRB': 'RS', 'SYC': 'SC',
    'SLE': 'SL', 'SGP': 'SG', 'SXM': 'SX', 'SVK': 'SK', 'SVN': 'SI', 'SLB': 'SB', 'SOM': 'SO', 'ZAF': 'ZA', 'SGS': 'GS',
    'SSD': 'SS', 'ESP': 'ES', 'LKA': 'LK', 'SDN': 'SD', 'SUR': 'SR', 'SJM': 'SJ', 'SWE': 'SE', 'CHE': 'CH', 'SYR': 'SY',
    'TWN': 'TW', 'TJK': 'TJ', 'TZA': 'TZ', 'THA': 'TH', 'TLS': 'TL', 'TGO': 'TG', 'TKL': 'TK', 'TON': 'TO', 'TTO': 'TT',
    'TUN': 'TN', 'TUR': 'TR', 'TKM': 'TM', 'TCA': 'TC', 'TUV': 'TV', 'UGA': 'UG', 'UKR': 'UA', 'ARE': 'AE', 'GBR': 'GB',
    'USA': 'US', 'UMI': 'UM', 'URY': 'UY', 'UZB': 'UZ', 'VUT': 'VU', 'VEN': 'VE', 'VNM': 'VN', 'VGB': 'VG', 'VIR': 'VI',
    'WLF': 'WF', 'ESH': 'EH', 'YEM': 'YE', 'ZMB': 'ZM', 'ZWE': 'ZW', 'XKX': 'XK', 'KOS': 'XK',
}
SKIP = {'ATA'}  # Antarctica does not project well and is never near a zone
# country → its bidding zones in the old file
SPLIT = {'IT': 'IT_', 'NO': 'NO_', 'SE': 'SE_', 'DK': 'DK_', 'GB': ('GB', 'NIE'), 'RU': ('RU', 'RU_KGD')}

old = {f['properties']['key']: make_valid(shape(f['geometry'])) for f in json.load(open(OLD))['features']}
osm = json.load(open(OSM))['features']


def polys(g):
    if g.is_empty:
        return []
    if g.geom_type == 'Polygon':
        return [g]
    return [p for q in getattr(g, 'geoms', []) for p in polys(q)]


def split(country, keys):
    """Cut an OSM country into its zones: overlap with the old shapes first, then nearest zone per 0.1° cell."""
    zones = {k: old[k] for k in keys}
    got = {k: [] for k in keys}
    tree_keys = list(zones)
    for P in polys(country):
        hits = {k: P.intersection(z.buffer(0.02)).area for k, z in zones.items()}
        hits = {k: a for k, a in hits.items() if a > 0}
        if len(hits) <= 1 or max(hits.values()) > 0.995 * P.area:
            # one zone (or none): the whole piece goes to it, or to the nearest one
            k = max(hits, key=hits.get) if hits else min(tree_keys, key=lambda k: zones[k].distance(P))
            got[k].append(P)
            continue
        used = []
        for k, z in zones.items():
            part = P.intersection(z)
            if not part.is_empty:
                got[k].append(part); used.append(part)
        rest = P.difference(unary_union(used)) if used else P
        # slivers along the coast: each zone takes what lies within ~10 km of it (borders stay smooth)
        for k, z in zones.items():
            if rest.is_empty: break
            claim = rest.intersection(z.buffer(0.1))
            if not claim.is_empty and claim.area > 0:
                got[k].append(claim); rest = rest.difference(claim)
        if rest.is_empty:
            continue
        x0, y0, x1, y1 = rest.bounds
        cells = []
        x = x0
        while x < x1:
            y = y0
            while y < y1:
                cells.append(box(x, y, x + 0.05, y + 0.05)); y += 0.05
            x += 0.05
        tree = STRtree(cells)
        for i in tree.query(rest):
            piece = cells[i].intersection(rest)
            if piece.is_empty or piece.area == 0:
                continue
            c = piece.representative_point()
            k = min(tree_keys, key=lambda k: zones[k].distance(c))
            got[k].append(piece)
    return {k: unary_union(v) for k, v in got.items() if v}


out = []
for f in osm:
    a3 = f['properties']['A3']
    if a3 in SKIP:
        continue
    key = A3.get(a3)
    if not key:
        print('skipped', a3, file=sys.stderr); continue
    g = make_valid(shape(f['geometry']))
    if key in SPLIT:
        s = SPLIT[key]
        keys = [k for k in old if k.startswith(s)] if isinstance(s, str) else list(s)
        for k, part in split(g, keys).items():
            out.append({'type': 'Feature', 'properties': {'key': k}, 'geometry': mapping(MultiPolygon(polys(part)))})
    else:
        out.append({'type': 'Feature', 'properties': {'key': key}, 'geometry': mapping(MultiPolygon(polys(g)))})

# OSM countries can include their territories and enclaves (US: Puerto Rico, ZA: Lesotho, IT: San Marino...):
# cut every small shape out of the bigger one that contains it, so no two shapes overlap
from shapely.strtree import STRtree as _T
G = [shape(f['geometry']) for f in out]
tree = _T(G)
for i, g in enumerate(G):
    if g.is_empty or g.area > 6:
        continue
    pt = g.representative_point()
    for j in tree.query(pt):
        if j != i and G[j].area > g.area and G[j].contains(pt):
            G[j] = G[j].difference(g)
for f, g in zip(out, G):
    f['geometry'] = mapping(MultiPolygon(polys(g)))
out = [f for f in out if f['geometry']['coordinates']]
json.dump({'type': 'FeatureCollection', 'features': out}, open(OUT, 'w'))
print(len(out), 'features', file=sys.stderr)
