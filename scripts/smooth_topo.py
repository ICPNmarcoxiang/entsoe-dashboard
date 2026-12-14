#!/usr/bin/env python3
"""Round the corners of every border (Chaikin), on the shared arcs of a TopoJSON, then write GeoJSON.

Each arc is smoothed once, with its two ends fixed, so the two countries along a border get exactly the same curve
and three-country corners stay closed. Also splits far-away overseas parts of FR / NL / NO_* into their own shapes.

  python3 scripts/smooth_topo.py topo.json out.geojson [chaikin iterations=2] [relax passes=4]
"""
import json
import math
import sys

src, out = sys.argv[1:3]
ITER = int(sys.argv[3]) if len(sys.argv) > 3 else 2
T = json.load(open(src))
tf = T.get('transform')


def decode(arc):
    if not tf:
        return [list(p) for p in arc]
    (sx, sy), (tx, ty) = tf['scale'], tf['translate']
    x = y = 0; pts = []
    for dx, dy in arc:
        x += dx; y += dy; pts.append([x * sx + tx, y * sy + ty])
    return pts


def chaikin(pts, n):
    for _ in range(n):
        if len(pts) < 3:
            return pts
        q = [pts[0]]
        for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
            q.append([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1])
            q.append([0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1])
        q.append(pts[-1])  # the ends stay put (they are shared by three or more borders)
        pts = q
    return pts


def relax(pts, n):
    """Iron out the small zigzags: each point moves towards the middle of its neighbours (ends fixed)."""
    for _ in range(n):
        if len(pts) < 3:
            return pts
        pts = [pts[0]] + [[0.5 * b[0] + 0.25 * (a[0] + c[0]), 0.5 * b[1] + 0.25 * (a[1] + c[1])] for a, b, c in zip(pts, pts[1:], pts[2:])] + [pts[-1]]
    return pts


RELAX = int(sys.argv[4]) if len(sys.argv) > 4 else 4
arcs = [chaikin(relax(decode(a), RELAX), ITER) for a in T['arcs']]


def ring(ids):
    pts = []
    for i in ids:
        a = arcs[i] if i >= 0 else arcs[~i][::-1]
        pts.extend(a if not pts else a[1:])
    return [[round(x, 3), round(y, 3)] for x, y in pts]


layer = next(iter(T['objects'].values()))
feats = []
# arcs on the outer ring of some shape: a hole made of these is another country, not a lake
outer_arcs = set()
for g in layer['geometries']:
    for p in ([g['arcs']] if g.get('type') == 'Polygon' else g.get('arcs', []) if g.get('type') == 'MultiPolygon' else []):
        if p:
            outer_arcs.update(i if i >= 0 else ~i for i in p[0])
for g in layer['geometries']:
    if g.get('type') == 'Polygon':
        polys = [g['arcs']]
    elif g.get('type') == 'MultiPolygon':
        polys = g['arcs']
    else:
        continue
    # holes: keep those another country fills (Lesotho, San Marino, the Vatican...), drop lakes
    rings = [[ring(p[0])] + [ring(h) for h in p[1:] if all((i if i >= 0 else ~i) in outer_arcs for i in h)] for p in polys if len(p[0])]
    rings = [r for r in rings if len(r[0]) >= 4]
    if not rings:
        continue
    key = g['properties']['key']
    feats.append({'type': 'Feature', 'properties': {'key': key}, 'geometry': {'type': 'MultiPolygon', 'coordinates': rings}})


def area(r):
    return abs(sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(r, r[1:]))) / 2


def cen(r):
    return sum(p[0] for p in r) / len(r), sum(p[1] for p in r) / len(r)


extra = []
for f in feats:
    k = f['properties']['key']
    if k not in ('FR', 'NL') and not k.startswith('NO_'):
        continue
    ps = f['geometry']['coordinates']
    mx, my = cen(max(ps, key=lambda p: area(p[0]))[0])
    near = [p for p in ps if math.hypot(cen(p[0])[0] - mx, cen(p[0])[1] - my) < 30]
    far = [p for p in ps if p not in near]
    if far:
        f['geometry']['coordinates'] = near
        name = {'FR': 'France', 'NL': 'Netherlands'}.get(k, 'Norway')
        extra.append({'type': 'Feature', 'properties': {'key': f'{name} (overseas)'}, 'geometry': {'type': 'MultiPolygon', 'coordinates': far}})
json.dump({'type': 'FeatureCollection', 'features': feats + extra}, open(out, 'w'), separators=(',', ':'))
print(len(feats) + len(extra), 'features', file=sys.stderr)
