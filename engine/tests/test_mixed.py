"""Mixed-use buildings (lib/mixed.py): stack checks, per-program requests,
floor-by-floor combination, and the run_scenario CLI with a stand-in
EnergyPlus. Numbers from the stand-in are placeholders."""
import json
import os
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
LOADS = os.path.dirname(HERE)
sys.path.insert(0, LOADS)

from lib import mixed, scenario  # noqa: E402

FAKE = os.path.join(HERE, 'fake_energyplus.py')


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

    def test_bad_stack_reported(self):
        out = self.run_cli({'station': 'chicago', 'stack': [{'type': 'office', 'floors': 2, 'inputs': {'wall_u': 1}}]})
        self.assertFalse(out['ok'])
        self.assertEqual(out['code'], 'bad_input')


if __name__ == '__main__':
    unittest.main()
