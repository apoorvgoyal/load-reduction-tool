"""Mixed-use buildings (lib/mixed.py): stack checks, per-program requests,
floor-by-floor combination, and the run_scenario CLI with a stand-in
EnergyPlus. Numbers from the stand-in are placeholders."""
import json
import os
import shutil
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
LOADS = os.path.dirname(HERE)
sys.path.insert(0, LOADS)

from lib import mixed, scenario  # noqa: E402

FAKE = os.path.join(HERE, 'fake_energyplus.py')
NODE = shutil.which('node')
CORE = os.path.join(os.path.dirname(LOADS), 'web', 'core.js')


def blend_run(profiles, groups=None):
    """A whole-building run with given timestep totals per design day (6 steps per hour)."""
    dds = {}
    for key, vals in profiles.items():
        prof = [['%02d:%02d' % divmod(10 * (i + 1), 60), v] for i, v in enumerate(vals)]
        dds[key] = {'kind': 'heating' if key.startswith('htg') else 'cooling', 'profile': prof,
                    'block': {'total_w': max(vals), 'sensible_w': 0.6 * max(vals), 'latent_w': 0.4 * max(vals),
                              'outdoor_air_w': 0.3 * max(vals), 'heat_recovery_w': 0.0, 'supply_air_m3s': 1.0,
                              'outdoor_air_m3s': 0.2, 'time': prof[vals.index(max(vals))][0]}}
    return {'ok': True, 'scenario': {'gfa_m2': 1000}, 'design_days': dds,
            'component_groups': groups or {'cooling': {'people': 1.0}, 'heating': {'walls': 2.0}}}


def fake_run(profiles, n=2):
    """A program run with given per-floor total_w timestep profiles {floor: [...]},
    the same profile on every design day."""
    times = ['%02d:00' % i for i in range(len(next(iter(profiles.values()))))]
    floors = {fk: {'steps': {s: list(v) for s in mixed.SERIES}} for fk, v in profiles.items()}
    dd = {'kind': 'cooling', 'timesteps_per_hour': n, 'step_times': times, 'floors': floors}
    return {'design_days': {'clg_db_0.4': dd}, 'components_by_floor': {}}


class StackTests(unittest.TestCase):
    def test_floor_keys(self):
        self.assertEqual(mixed.floor_keys(1), ['S'])
        self.assertEqual(mixed.floor_keys(2), ['G', 'T'])
        self.assertEqual(mixed.floor_keys(5), ['G', 'M', 'M', 'M', 'T'])

    def test_check_stack(self):
        st = mixed.check_stack({'stack': [{'type': 'retail', 'floors': 1}, {'type': 'office', 'floors': 4},
                                          {'type': 'hotel', 'floors': 3}]})
        self.assertEqual([(p['first'], p['last']) for p in st], [(1, 1), (2, 5), (6, 8)])
        self.assertEqual(mixed.counts(st[0], 8), {'G': 1})
        self.assertEqual(mixed.counts(st[1], 8), {'M': 4})
        self.assertEqual(mixed.counts(st[2], 8), {'M': 2, 'T': 1})
        for bad in ([], [{'type': 'nope', 'floors': 1}], [{'type': 'office', 'floors': 0}],
                    [{'type': 'office', 'floors': 2.5}], [{'type': 'office', 'floors': 2, 'inputs': {'wwr': 0.3}}]):
            with self.assertRaises(mixed.MixedError):
                mixed.check_stack({'stack': bad})
        with self.assertRaises(mixed.MixedError):
            mixed.check_stack({'n_floors': 5, 'stack': [{'type': 'office', 'floors': 4}]})

    def test_program_users_share_the_shell(self):
        stack = mixed.check_stack({'stack': [{'type': 'retail', 'floors': 1},
                                             {'type': 'hotel', 'floors': 2, 'inputs': {'t_cool_c': 23.5}}]})
        shell, _ = scenario.resolve(mixed.shell_user({'station': 'chicago', 'gfa_m2': 6000, 'wwr': 0.3}, stack), '5A')
        users = mixed.program_users(shell, stack)
        resolved = [scenario.resolve(u, '5A')[0] for u in users]
        for k in mixed.SHELL_FIELDS:
            if k in shell:
                self.assertEqual(resolved[0][k], resolved[1][k], k)
        self.assertEqual(resolved[0]['wwr'], 0.3)
        self.assertEqual(resolved[0]['n_floors'], 3)
        self.assertEqual(resolved[1]['t_cool_c'], 23.5)
        hotel = scenario.resolve({'type': 'hotel', 'station': 'chicago'}, '5A')[0]
        self.assertEqual(resolved[1]['lpd_w_m2'], hotel['lpd_w_m2'])
        self.assertEqual(resolved[1]['type'], 'hotel')


class CombineTests(unittest.TestCase):
    def test_one_program_is_the_sum_of_its_floors(self):
        stack = mixed.check_stack({'stack': [{'type': 'office', 'floors': 4}]})
        run = fake_run({'G': [1, 2, 3, 4], 'M': [2, 2, 2, 2], 'T': [3, 1, 1, 1]})
        out = mixed.combine(stack, [run])['design_days']['clg_db_0.4']
        tot = [1 + 2 * 2 + 3, 2 + 2 * 2 + 1, 3 + 2 * 2 + 1, 4 + 2 * 2 + 1]
        best = max((tot[i - 1] + tot[i]) / 2 for i in range(1, 4))      # one-hour (two-step) mean
        self.assertAlmostEqual(out['block']['total_w'], best)
        self.assertAlmostEqual(out['programs'][0]['at_building_peak_w'], best)
        self.assertEqual(out['block']['max_timestep_w'], max(tot))

    def test_programs_peaking_apart_show_diversity(self):
        stack = mixed.check_stack({'stack': [{'type': 'office', 'floors': 1}, {'type': 'hotel', 'floors': 1}]})
        day = fake_run({'G': [10, 10, 0, 0], 'T': [0, 0, 0, 0]}, n=1)     # office peaks early
        eve = fake_run({'G': [0, 0, 0, 0], 'T': [0, 0, 8, 8]}, n=1)       # hotel peaks late
        out = mixed.combine(stack, [day, eve])['design_days']['clg_db_0.4']
        self.assertEqual(out['block']['total_w'], 10)
        self.assertEqual(out['sum_of_program_peaks_w'], 18)
        self.assertAlmostEqual(out['diversity'], 10 / 18)
        self.assertEqual(sum(p['at_building_peak_w'] for p in out['programs']), out['block']['total_w'])
        self.assertEqual([p['own_peak_time'] for p in out['programs']], ['00:00', '02:00'])


class BlendTests(unittest.TestCase):
    def runs(self):
        import math
        day = [100 + 900 * max(0.0, math.sin(math.pi * (i - 48) / 72)) for i in range(144)]     # peaks mid-afternoon
        eve = [100 + 700 * max(0.0, math.sin(math.pi * (i - 90) / 54)) for i in range(144)]     # peaks in the evening
        return [blend_run({'clg_db_0.4': day, 'htg_99.6': [500.0] * 144}),
                blend_run({'clg_db_0.4': eve, 'htg_99.6': [300.0] * 144})]

    def test_blend_is_coincident(self):
        mix = mixed.check_mix({'mix': [{'type': 'office', 'share': 0.6}, {'type': 'hotel', 'share': 0.4}]})
        out = mixed.blend(mix, self.runs())['design_days']
        c = out['clg_db_0.4']
        own = sum(m['share'] * max(r['design_days']['clg_db_0.4']['profile'][t][1] for t in range(144))
                  for m, r in zip(mix, self.runs()))
        self.assertLess(c['block']['total_w'], own)                 # the two peak at different hours
        self.assertAlmostEqual(sum(u['at_peak_w'] for u in c['uses']), c['block']['total_w'])
        self.assertAlmostEqual(out['htg_99.6']['block']['total_w'], 0.6 * 500 + 0.4 * 300)

    def test_check_mix(self):
        for bad in ([], [{'type': 'office', 'share': 0.5}], [{'type': 'office', 'share': 0.5}, {'type': 'office', 'share': 0.5}],
                    [{'type': 'office', 'share': 1.2}], [{'type': 'office', 'share': 1, 'inputs': {'wwr': 0.2}}]):
            with self.assertRaises(mixed.MixedError):
                mixed.check_mix({'mix': bad})

    @unittest.skipUnless(NODE, 'node not installed')
    def test_page_blend_matches_python(self):
        mix = mixed.check_mix({'mix': [{'type': 'office', 'share': 0.6}, {'type': 'hotel', 'share': 0.4}]})
        py = mixed.blend(mix, self.runs())
        js = subprocess.run([NODE, '-e', '''
            const C = require(process.argv[1]); const d = JSON.parse(require("fs").readFileSync(0, "utf8"));
            const b = C.blendResults(d.runs.map((r, i) => ({result: C.energyplusResult(r), share: d.shares[i]})));
            const o = {}; for (const k in b.dd) o[k] = {total: b.dd[k].total_w, time: b.dd[k].time, uses: b.dd[k].uses};
            o.groups = b.groups; process.stdout.write(JSON.stringify(o));''', CORE],
            input=json.dumps({'runs': self.runs(), 'shares': [m['share'] for m in mix]}), capture_output=True, text=True)
        self.assertEqual(js.returncode, 0, js.stderr)
        out = json.loads(js.stdout)
        for k, d in py['design_days'].items():
            self.assertAlmostEqual(out[k]['total'], d['block']['total_w'], places=6)
            self.assertEqual(out[k]['time'], d['block']['time'])
            for a, b in zip(out[k]['uses'], d['uses']):
                self.assertAlmostEqual(a, b['at_peak_w'], places=6)
        self.assertEqual(out['groups'], py['component_groups'])


class CliTests(unittest.TestCase):
    def run_cli(self, user):
        env = dict(os.environ, ENERGYPLUS_EXE=FAKE)
        p = subprocess.run([sys.executable, os.path.join(LOADS, 'run_scenario.py'), '-'],
                           input=json.dumps(user), capture_output=True, text=True, env=env)
        return json.loads(p.stdout)

    def test_stack_matches_plain_run(self):
        base = {'station': 'chicago', 'gfa_m2': 8000, 'n_floors': 5}
        plain = self.run_cli(dict(base, type='office'))
        mx = self.run_cli(dict(base, stack=[{'type': 'office', 'floors': 5}]))
        self.assertTrue(mx['ok'], mx)
        self.assertEqual(mx['mode'], 'mixed')
        for k, d in plain['design_days'].items():
            self.assertAlmostEqual(mx['design_days'][k]['block']['total_w'], d['block']['total_w'], places=2)

    def test_three_programs(self):
        mx = self.run_cli({'station': 'chicago', 'gfa_m2': 8000, 'stack': [
            {'type': 'retail', 'floors': 1}, {'type': 'office', 'floors': 3}, {'type': 'hotel', 'floors': 2}]})
        self.assertTrue(mx['ok'], mx)
        self.assertEqual(mx['engine']['runs'], 3)
        self.assertEqual(mx['scenario']['n_floors'], 6)
        self.assertEqual([p['floors'] for p in mx['stack']], [[1, 1], [2, 4], [5, 6]])

    def test_mix_cli(self):
        mx = self.run_cli({'station': 'chicago', 'gfa_m2': 8000, 'n_floors': 4,
                           'mix': [{'type': 'retail', 'share': 0.25}, {'type': 'office', 'share': 0.75}]})
        self.assertTrue(mx['ok'], mx)
        self.assertEqual(mx['mode'], 'mix')
        self.assertEqual(mx['engine']['runs'], 2)
        self.assertEqual([m['type'] for m in mx['mix']], ['retail', 'office'])

    def test_bad_stack_reported(self):
        out = self.run_cli({'station': 'chicago', 'stack': [{'type': 'office', 'floors': 2, 'inputs': {'wall_u': 1}}]})
        self.assertFalse(out['ok'])
        self.assertEqual(out['code'], 'bad_input')


if __name__ == '__main__':
    unittest.main()
