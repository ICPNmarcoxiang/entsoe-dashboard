#!/usr/bin/env python3
"""Build geo/zones.geojson (bidding-zone shapes for the 3D map) from Natural Earth (public domain).

Countries come straight from Natural Earth admin-1 regions dissolved per country. Italy, Denmark,
Norway and Sweden are split into their bidding zones by grouping regions: this follows the real
zone borders only approximately (NO and SE zones don't follow county lines exactly).

Usage (needs Node for mapshaper):
  curl -LO https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_1_states_provinces.geojson
  python3 scripts/build_zones.py ne_10m_admin_1_states_provinces.geojson
"""
import json, subprocess, sys, tempfile, os

IT = {'NORD': ["Piemonte", "Valle d'Aosta", "Lombardia", "Trentino-Alto Adige", "Veneto", "Friuli-Venezia Giulia", "Liguria", "Emilia-Romagna"],
      'CNOR': ['Toscana', 'Marche'], 'CSUD': ['Lazio', 'Umbria', 'Abruzzo', 'Campania'], 'SUD': ['Molise', 'Apulia', 'Basilicata'],
      'CALA': ['Calabria'], 'SICI': ['Sicily'], 'SARD': ['Sardegna']}
IT_BY_REGION = {r: 'IT_' + z for z, rs in IT.items() for r in rs}
DK = {'Nordjylland': 'DK_1', 'Midtjylland': 'DK_1', 'Syddanmark': 'DK_1', 'Hovedstaden': 'DK_2', 'Sjaælland': 'DK_2'}
NO = {**{k: 'NO_1' for k in ['Oslo', 'Akershus', 'Østfold', 'Hedmark', 'Oppland', 'Buskerud', 'Vestfold', 'Telemark']},
      **{k: 'NO_2' for k in ['Aust-Agder', 'Vest-Agder', 'Rogaland']}, **{k: 'NO_5' for k in ['Hordaland', 'Sogn og Fjordane']},
      **{k: 'NO_3' for k in ['Møre og Romsdal', 'Sør-Trøndelag', 'Nord-Trøndelag']}, **{k: 'NO_4' for k in ['Nordland', 'Troms', 'Finnmark']}}
SE = {'Norrbotten': 'SE_1', **{k: 'SE_2' for k in ['Västerbotten', 'Jämtland', 'Västernorrland', 'Gävleborg']},
      **{k: 'SE_4' for k in ['Skåne', 'Blekinge', 'Kronoberg', 'Halland']}}  # all other counties: SE_3
A3 = {'AUT': 'AT', 'BEL': 'BE', 'CHE': 'CH', 'CZE': 'CZ', 'DEU': 'DE', 'LUX': 'LU', 'FRA': 'FR', 'NLD': 'NL', 'POL': 'PL', 'SVK': 'SK', 'SVN': 'SI',
      'HUN': 'HU', 'ESP': 'ES', 'PRT': 'PT', 'FIN': 'FI', 'EST': 'EE', 'LVA': 'LV', 'LTU': 'LT', 'GRC': 'GR', 'BGR': 'BG', 'ROU': 'RO', 'HRV': 'HR',
      'SRB': 'RS', 'BIH': 'BA', 'MNE': 'ME', 'MKD': 'MK', 'ALB': 'AL', 'IRL': 'IE', 'BLR': 'BY', 'UKR': 'UA', 'TUR': 'TR', 'MDA': 'MD', 'MLT': 'MT',
      # background only (not ENTSO-E zones)
      'KOS': 'XK', 'ISL': 'IS', 'CYP': 'CY', 'CYN': 'CY', 'MAR': 'MA', 'DZA': 'DZ', 'TUN': 'TN', 'LBY': 'LY', 'GEO': 'GE', 'ARM': 'AM', 'AZE': 'AZ',
      'KAZ': 'KZ', 'AND': 'AD', 'MCO': 'MC', 'SMR': 'SM', 'VAT': 'VA', 'LIE': 'LI', 'SYR': 'SY', 'IRQ': 'IQ', 'IRN': 'IR', 'LBN': 'LB', 'ISR': 'IL',
      'PSX': 'PS', 'JOR': 'JO', 'FRO': 'FO', 'IMN': 'IM', 'GGY': 'GG', 'JEY': 'JE', 'ALD': 'FI', 'GIB': 'GI'}


def key_of(p):
    a3, name, region = p['adm0_a3'], p['name'], p.get('region')
    if a3 == 'ITA': return IT_BY_REGION.get(region)
    if a3 == 'DNK': return DK.get(name)
    if a3 == 'NOR': return NO.get(name)  # Svalbard and Bouvet Island are left out
    if a3 == 'SWE': return SE.get(name, 'SE_3')
    if a3 == 'GBR': return 'NIE' if p.get('geonunit') == 'Northern Ireland' else 'GB'
    if a3 == 'RUS': return 'RU_KGD' if name and 'Kalin' in name else 'RU'
    return A3.get(a3)


def main(src, out='geo/zones.geojson'):
    data = json.load(open(src))
    feats = [{'type': 'Feature', 'properties': {'key': k}, 'geometry': f['geometry']}
             for f in data['features'] if (k := key_of(f['properties']))]
    with tempfile.TemporaryDirectory() as tmp:
        keyed = os.path.join(tmp, 'keyed.geojson'); dst = os.path.join(tmp, 'zones.geojson')
        json.dump({'type': 'FeatureCollection', 'features': feats}, open(keyed, 'w'))
        subprocess.run(['npx', '--yes', 'mapshaper@0.6', keyed, '-clip', 'bbox=-25,33,46,72', '-dissolve', 'key',
                        '-simplify', '4%', 'keep-shapes', '-filter-islands', 'min-area=150km2',
                        '-o', dst, 'format=geojson', 'precision=0.01'], check=True)
        d = json.load(open(dst))
    d['features'] = [f for f in d['features'] if f.get('geometry')]
    os.makedirs(os.path.dirname(out), exist_ok=True)
    json.dump(d, open(out, 'w'), separators=(',', ':'))
    print(f'{out}: {len(d["features"])} shapes')


if __name__ == '__main__':
    main(*sys.argv[1:])
