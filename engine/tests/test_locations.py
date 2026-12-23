"""Global locations: ASHRAE 169 zones, stand-in stations, global-station
models and the north-south mirror (Python and web/core.js)."""
import json
import os
import shutil
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
LOADS = os.path.dirname(HERE)
TOOL = os.path.dirname(LOADS)
sys.path.insert(0, LOADS)

from lib import features, locations, scenario  # noqa: E402
import run_scenario  # noqa: E402
import web_files  # noqa: E402

NODE = shutil.which('node')
INDEX = os.path.join(LOADS, 'stations_global.json')


class ThermalZoneTests(unittest.TestCase):
    # 2021 IECC Table C301.3 (SI): CDD10C and HDD18C bounds.
    def test_boundaries(self):
        cases = [((6001, 0), 0), ((6000, 0), 1), ((5001, 0), 1), ((5000, 0), 2), ((3501, 900), 2),
                 ((3500, 2000), 3), ((3000, 2001), 4), ((1000, 3000), 4), ((1000, 3001), 5),
                 ((800, 4000), 5), ((800, 4001), 6), ((500, 5000), 6), ((500, 5001), 7),
                 ((100, 7000), 7), ((100, 7001), 8)]
        for (cdd, hdd), z in cases:
            self.assertEqual(locations.thermal_zone(cdd, hdd), z, (cdd, hdd))
        self.assertIsNone(locations.thermal_zone(None, 100))

    def test_letters(self):
        self.assertEqual(locations.zone169(1689, 3506, '5A', 'Dfa')['zone'], '5A')
        # No ASHRAE zone in the file: Koppen group B means dry.
        self.assertEqual(locations.zone169(6579, 0, None, 'BWh')['zone'], '0B')
        self.assertEqual(locations.zone169(6579, 0, None, 'Af')['zone'], '0A')
        # Zones 7 and 8 carry no letter.
        self.assertEqual(locations.zone169(500, 6000, '7', 'Dfc')['zone'], '7')
        # Thermal number from the degree days even where the file's zone differs.
        self.assertEqual(locations.zone169(6579, 0, '1A', 'Af')['zone'], '0A')

    def test_stat_parsing(self):
        stem = 'USA_IL_Chicago-OHare.Intl.AP.725300_TMY3'
        with open(os.path.join(LOADS, 'weather', stem + '.stat'), 'rb') as f:
            c = locations.parse_stat_climate(f.read().decode('latin-1'))
        self.assertEqual(c['zone_file'], '5A')
        self.assertEqual(locations.zone169(c['cdd10'], c['hdd18'], c['zone_file'], c['koppen'])['zone'], '5A')


class StandinTests(unittest.TestCase):
    def _st(self, id_, zone, h, c, d):
        n = int(zone[0])
        return {'id': id_, 'zone169': {'number': n, 'letter': zone[1:]},
                'design': {'htg_99.6:max_db_c': h, 'clg_db_0.4:max_db_c': c, 'clg_dp_0.4:humidity_value': d}}

    def test_same_zone_number_only_and_closest(self):
        trained = [self._st('a', '5A', -20, 32, 22), self._st('b', '5B', -18, 30, 15), self._st('c', '4A', -10, 33, 23)]
        loc = self._st('x', '5A', -12, 31, 21)
        s = locations.standin(loc, trained)
        self.assertEqual(s['id'], 'a')               # same letter wins over closer conditions
        self.assertEqual(s['diffs']['heating 99.6% dry-bulb'], 8.0)
        loc = self._st('y', '5C', -19, 30, 16)
        self.assertEqual(locations.standin(loc, trained)['id'], 'b')
        self.assertIsNone(locations.standin(self._st('z', '0A', 20, 35, 26), trained))


@unittest.skipUnless(os.path.exists(INDEX), 'run engine/fetch_weather_global.py first')
class GlobalStationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(INDEX) as f:
            cls.index = json.load(f)
        cls.by_id = {s['id']: s for s in cls.index['stations']}

    def test_trained_stations_keep_their_ids_and_zones(self):
        with open(os.path.join(LOADS, 'stations.json')) as f:
            ids = [s['id'] for s in json.load(f)['stations']]
        for i in ids:
            self.assertTrue(self.by_id[i]['trained'], i)
            self.assertIsNone(self.by_id[i]['standin'])
            st, ddy, stat = run_scenario.load_station(i)
            self.assertEqual(self.by_id[i]['zone169']['zone'], stat['climate_zone'], i)

    def test_every_untrained_station_has_a_standin_unless_zone_uncovered(self):
        covered = {s['zone169']['number'] for s in self.index['stations'] if s['trained']}
        for s in self.index['stations']:
            if s['trained']:
                continue
            self.assertEqual(bool(s['standin']), s['zone169']['number'] in covered, s['id'])
            p = os.path.join(LOADS, 'weather', 'global', s['id'] + '.json')
            self.assertTrue(os.path.isfile(p), s['id'])

    def test_global_station_builds_a_model_with_its_own_design_days(self):
        sid = 'SGP_Singapore.486980_IWEC'
        p = run_scenario.prepare({'type': 'office', 'station': sid, 'gfa_m2': 10000, 'n_floors': 4})
        self.assertIn('SINGAPORE_SGP', p['idf'])
        self.assertEqual(len([l for l in p['idf'].splitlines() if l.strip().startswith('SizingPeriod:DesignDay')]), 8)
        self.assertEqual(p['sc']['climate_zone'], '0A')
        # Zone 0 has no envelope defaults: zone 1 values, said so.
        self.assertIn('zone 1A values used', p['prov']['wall_u'])
        self.assertTrue(run_scenario.station_entry(sid)['epw_url'].endswith(sid + '.epw'))

    def test_web_files_serves_global_json_only(self):
        sid = 'SGP_Singapore.486980_IWEC'
        self.assertTrue(web_files.resolve('weather/global/%s.json' % sid))
        self.assertIsNone(web_files.resolve('weather/global/%s.ddy' % sid))
        self.assertIsNone(web_files.resolve('weather/global/../stations.json'))
        self.assertIsNone(web_files.resolve('weather/global/nope.json'))

    def test_unknown_station_is_rejected(self):
        with self.assertRaises(scenario.ScenarioError):
            run_scenario.load_station('../stations')


class MirrorTests(unittest.TestCase):
    def _sc(self, **kw):
        sc, _ = scenario.resolve(dict({'type': 'office', 'station': 'chicago', 'gfa_m2': 8000, 'n_floors': 4,
                                       'north_axis_deg': 30.0}, **kw), '5A')
        return sc

    def test_mirror_maps_azimuth_to_180_minus(self):
        sc = self._sc(adiabatic_wall_n=True)
        m = features.mirror_ns(sc)
        self.assertEqual(m['north_axis_deg'], 330.0)
        self.assertTrue(m['adiabatic_wall_s'])
        self.assertFalse(m['adiabatic_wall_n'])
        az = sorted(round(a, 6) for a, _, _ in features.facades(sc))
        azm = sorted(round((180.0 - a) % 360.0, 6) for a, _, _ in features.facades(m))
        self.assertEqual(az, azm)
        self.assertEqual(features.mirror_ns(m)['north_axis_deg'], 30.0)

    @unittest.skipUnless(NODE, 'node not installed')
    def test_js_mirror_matches_python(self):
        cases = [self._sc(), self._sc(adiabatic_wall_s=True, north_axis_deg=75.0)]
        script = ("var C=require(%r);console.log(JSON.stringify(%s.map(function(sc){return C.features(C.mirrorNS(sc));})));"
                  % (os.path.join(TOOL, 'web', 'core.js'), json.dumps(cases)))
        js = json.loads(subprocess.run([NODE, '-e', script], capture_output=True, text=True, check=True).stdout)
        for sc, jf in zip(cases, js):
            for u, v in zip(features.features(features.mirror_ns(sc)), jf):
                self.assertAlmostEqual(u, v, places=9)


if __name__ == '__main__':
    unittest.main()
