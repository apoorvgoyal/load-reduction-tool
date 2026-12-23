"""Build the global location list from the DOE EnergyPlus weather library.

    python3 engine/fetch_weather_global.py [--cache DIR]

Lists every station in the library (all six WMO regions), downloads each
.ddy and .stat into a cache (default: a temporary folder; pass --cache to
reuse one), and keeps one station per WMO number that has all eight ASHRAE
design days this tool runs and ASHRAE Handbook degree days. For each it writes

  engine/weather/global/<stem>.json   design days (IDF text), site, ground
                                      temperatures and ASHRAE 169 zone
  engine/stations_global.json         the index (no design-day text)
  web/data/loads-locations.js         the page's search list, with each
                                      location's stand-in trained station

The 27 trained stations keep their own files (engine/weather/*.ddy|stat) and
ids; their WMO numbers map to them. Nothing is estimated: every value is read
from the files, and zones follow engine/lib/locations.py.
"""
import argparse
import concurrent.futures as cf
import json
import os
import re
import sys
import tempfile
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from lib import locations, weather  # noqa: E402
from build_data import design_days_ui  # noqa: E402

BUCKET = 'https://energyplus-weather.s3.amazonaws.com/'
OUT_DIR = os.path.join(HERE, 'weather', 'global')
# Preferred dataset when one WMO station has several files. The design days
# come from the ASHRAE Handbook either way; this only picks a weather file.
DATASET_ORDER = ['TMY3', 'CWEC', 'IWEC', 'TMY2', 'TMY', 'CSWD', 'ISHRAE', 'INMET', 'SWERA', 'RMY', 'NIWA',
                 'IMGW', 'IGDG', 'SWEC', 'ETMY', 'ArgTMY', 'ITMY', 'KISR', 'MSI', 'INETI']
WMO = re.compile(r'[._](\d{4,6})_([A-Za-z0-9.]+)$')
COUNTRY = json.load(open(os.path.join(HERE, 'countries.json')))


def list_keys():
    keys, token = [], None
    while True:
        url = BUCKET + '?list-type=2' + ('&continuation-token=' + urllib.parse.quote(token) if token else '')
        x = urllib.request.urlopen(url, timeout=60).read().decode()
        keys += re.findall(r'<Key>([^<]+)</Key>', x)
        m = re.search(r'<NextContinuationToken>([^<]+)<', x)
        if not m:
            return keys
        token = m.group(1)


def fetch(keys, cache):
    def one(k):
        p = os.path.join(cache, os.path.basename(k))
        if not os.path.exists(p):
            b = urllib.request.urlopen(BUCKET + urllib.parse.quote(k), timeout=60).read()
            with open(p + '.part', 'wb') as f:
                f.write(b)
            os.replace(p + '.part', p)
    with cf.ThreadPoolExecutor(16) as ex:
        list(ex.map(one, keys))


def label_of(stem, country):
    rest = stem.split('_', 1)[1]
    rest = WMO.sub('', rest)
    region = None
    if '_' in rest:
        region, rest = rest.split('_', 1)
    words = [w for w in re.split(r'[._]+', rest) if w]
    # Australian and Chinese file names put the state or province first
    # ("NSW.Sydney", "Gansu.Yumenzhen"); show it after the place name.
    if country == 'CHN' and words[:2] == ['Hong', 'Kong']:
        words = ['Hong Kong'] + words[2:]
    elif country == 'CHN' and words[:2] == ['Nei', 'Mongol']:
        words = ['Nei Mongol'] + words[2:]
    if not region and country in ('AUS', 'CHN') and len(words) > 1 and words[0] != 'Hong Kong':
        region, words = words[0], words[1:]
    name = ' '.join(words).strip()
    if region and region.lower() == name.lower():      # "Beijing.Beijing"
        region = None
    where = [region] if region and country in ('USA', 'CAN', 'AUS', 'BRA', 'CHN') else []
    return ', '.join([name] + where + [COUNTRY.get(country, country)])


def dataset_rank(ds):
    base = ds.split('.')[0]
    return DATASET_ORDER.index(base) if base in DATASET_ORDER else len(DATASET_ORDER)


def build(cache):
    with open(os.path.join(HERE, 'stations.json')) as f:
        manifest = json.load(f)
    trained_stem = {os.path.basename(s['path']): s for s in manifest['stations']}
    keys = list_keys()
    stems = {}
    for k in keys:
        if k.endswith('.ddy') or k.endswith('.stat'):
            stem = os.path.basename(k).rsplit('.', 1)[0]
            stems.setdefault(stem, {})[k.rsplit('.', 1)[1]] = k
    stems = {s: v for s, v in stems.items() if 'ddy' in v and 'stat' in v}
    fetch([k for v in stems.values() for k in v.values()], cache)

    cand, skipped = {}, {'missing design days': 0, 'missing degree days': 0, 'no WMO number': 0}
    for stem, k in sorted(stems.items()):
        m = WMO.search(stem)
        if not m:
            skipped['no WMO number'] += 1
            continue
        ddy_text = weather.read_text(os.path.join(cache, stem + '.ddy'))
        ddy = weather.parse_ddy_text(ddy_text)
        if set(ddy['design_days']) != set(weather.DESIGN_DAY_KEYS) or not ddy['location']:
            skipped['missing design days'] += 1
            continue
        stat_text = weather.read_text(os.path.join(cache, stem + '.stat'))
        clim = locations.parse_stat_climate(stat_text)
        z = locations.zone169(clim['cdd10'], clim['hdd18'], clim['zone_file'], clim['koppen'])
        if not z:
            skipped['missing degree days'] += 1
            continue
        cand.setdefault(m.group(1), []).append((stem, k, ddy, ddy_text, stat_text, clim, z, m.group(2)))

    os.makedirs(OUT_DIR, exist_ok=True)
    for f in os.listdir(OUT_DIR):
        if f.endswith('.json'):
            os.remove(os.path.join(OUT_DIR, f))
    rows, trained, seen = [], [], {}
    for wmo, group in sorted(cand.items()):
        group.sort(key=lambda g: (g[0] not in trained_stem, dataset_rank(g[7]), g[0]))
        stem, k, ddy, ddy_text, stat_text, clim, z, ds = group[0]
        country = stem.split('_', 1)[0]
        tr = trained_stem.get(stem)
        loc = ddy['location']
        row = {
            'id': tr['id'] if tr else stem,
            'label': tr['label'] if tr else label_of(stem, country),
            'country': country, 'wmo': wmo, 'dataset': ds, 'path': os.path.dirname(k['ddy']),
            'lat': loc['latitude'], 'lon': loc['longitude'], 'elevation_m': loc['elevation_m'],
            'zone169': z, 'zone_file': clim['zone_file'], 'koppen': clim['koppen'],
            'cdd10': clim['cdd10'], 'hdd18': clim['hdd18'],
            'design': locations.design_summary(ddy), 'design_source': ddy['source_note'],
            'trained': bool(tr),
        }
        if row['label'] in seen:       # two stations with the same name: add the WMO number
            row['label'] += ' (WMO %s)' % wmo
        seen[row['label']] = True
        rows.append(row)
        if tr:
            trained.append(row)
            continue
        objs = [o for o in weather.parse_idf_objects(ddy_text)
                if o[0].lower() in ('site:location', 'runperiodcontrol:daylightsavingtime') or
                (o[0].lower() == 'sizingperiod:designday' and
                 any(dd['name'] == o[1][0] for dd in ddy['design_days'].values()))]
        text = ''.join('%s,\n  %s;\n' % (t, ','.join(fs)) for t, fs, _ in objs)
        stat = weather.parse_stat_text(stat_text)
        rec = dict(row, ddy=text, ground_temps_0p5m=stat['ground_temps_0p5m'], design_days_ui=design_days_ui(ddy),
                   source=BUCKET + k['ddy'])
        with open(os.path.join(OUT_DIR, stem + '.json'), 'w') as f:
            json.dump(rec, f, separators=(',', ':'))
    missing = set(s['id'] for s in manifest['stations']) - set(t['id'] for t in trained)
    if missing:
        raise SystemExit('trained stations not found in the library: %s' % sorted(missing))
    for r in rows:
        r['standin'] = None if r['trained'] else locations.standin(r, trained)

    index = {'_source': 'U.S. DOE EnergyPlus weather library (%s), all WMO regions. One station per WMO number '
                        'with all eight ASHRAE design days; design conditions as printed in each .ddy.' % BUCKET,
             'zone_source': locations.ZONE_SOURCE, 'zone_verify': locations.ZONE_VERIFY,
             'skipped': skipped, 'stations': rows}
    with open(os.path.join(HERE, 'stations_global.json'), 'w') as f:
        json.dump(index, f, indent=0, separators=(',', ':'))
    page = {'source': index['_source'], 'zone_source': index['zone_source'],
            'fields': ['id', 'label', 'country', 'lat', 'lon', 'zone', 'standin', 'diffs', 'trained'],
            'compare': [c[2] for c in locations.COMPARE],
            'rows': [[r['id'], r['label'], r['country'], r['lat'], r['lon'], r['zone169']['zone'],
                      r['standin']['id'] if r['standin'] else None,
                      [r['standin']['diffs'][c[2]] for c in locations.COMPARE] if r['standin'] else None,
                      1 if r['trained'] else 0] for r in rows]}
    with open(os.path.join(ROOT, 'web', 'data', 'loads-locations.js'), 'w') as f:
        f.write('// Generated by engine/fetch_weather_global.py - do not edit by hand.\n')
        f.write('var LOADS_LOCATIONS = %s;\n' % json.dumps(page, separators=(',', ':'), ensure_ascii=False))
    print('%d locations (%d trained), skipped %s' % (len(rows), len(trained), skipped))


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--cache', help='folder for downloaded .ddy/.stat files (kept between runs)')
    a = ap.parse_args()
    if a.cache:
        os.makedirs(a.cache, exist_ok=True)
        build(a.cache)
    else:
        with tempfile.TemporaryDirectory() as d:
            build(d)
