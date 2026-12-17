"""Mixed-use buildings: programs stacked floor by floor in one shell.

A mixed-use request is an ordinary scenario (the shell: location, size,
floors, envelope) plus a `stack`, listed from the ground floor up:

    {"station": "chicago", "gfa_m2": 20000, "n_floors": 8, ...,
     "stack": [{"type": "retail", "floors": 1},
               {"type": "office", "floors": 4},
               {"type": "hotel",  "floors": 3, "inputs": {"t_cool_c": 23.5}}]}

Floors exchange no heat in the model (the slabs between them are adiabatic),
so a building is exactly the sum of its floors. Each program is run once as
the whole shell with that program's inputs (its building type's defaults plus
any `inputs`), and the floors it occupies are taken from that run: the ground
floor (G), the middle floor (M, counted once per middle floor it occupies) or
the top floor (T). Adding those floors timestep by timestep gives the
building's load, and its peak is found exactly as for a single run: the
highest one-hour average (lib/results.py). A one-program stack therefore
reproduces the ordinary run of that building.

Pure Python with no I/O: used by run_scenario.py natively and under Pyodide
in the browser."""

from . import scenario

# Inputs set by each program's use. Everything else (location, size, shape,
# envelope, infiltration, sizing factors) belongs to the shared shell.
PROGRAM_FIELDS = (
    'm2_per_person', 'activity_w_per_person', 'lpd_w_m2', 'epd_w_m2', 'unoccupied_internal_fraction',
    'occ_start_h', 'occ_hours', 'occ_days_per_week', 't_heat_c', 't_cool_c', 'setback_heat_c', 'setup_cool_c',
    'oa_per_person_ls', 'oa_per_area_ls_m2', 'oa_ach', 'oa_unoccupied_fraction', 'hvac_start_before_occ_h',
    'erv_sensible_eff', 'erv_latent_eff', 'cooling_supply_air_c', 'heating_supply_air_c')
SHELL_FIELDS = tuple(k for k in scenario.FIELDS if k not in PROGRAM_FIELDS + ('type',))

# Block values added up across floors and averaged over the peak hour.
SERIES = ('total_w', 'sensible_w', 'latent_w', 'zone_sensible_w', 'outdoor_air_w', 'heat_recovery_w',
          'supply_air_m3s', 'outdoor_air_m3s')


class MixedError(ValueError):
    pass


def floor_keys(n):
    """Modelled floor standing for each storey, ground floor first (lib/idf.py)."""
    if n == 1:
        return ['S']
    return ['G'] + ['M'] * (n - 2) + ['T']


def check_stack(user):
    """The stack, validated: [{'type', 'floors', 'name', 'inputs', 'first', 'last'}], ground floor up."""
    stack = user.get('stack')
    if not isinstance(stack, list) or not stack:
        raise MixedError('stack must list at least one program, ground floor first')
    types = scenario.load_archetypes()['types']
    out, f = [], 1
    for i, p in enumerate(stack):
        if not isinstance(p, dict):
            raise MixedError('stack[%d] must be an object' % i)
        t, n = p.get('type'), p.get('floors')
        if t not in types:
            raise MixedError('stack[%d]: unknown building type %r' % (i, t))
        if not isinstance(n, int) or isinstance(n, bool) or n < 1:
            raise MixedError('stack[%d]: floors must be a whole number of at least 1' % i)
        inputs = p.get('inputs') or {}
        if not isinstance(inputs, dict):
            raise MixedError('stack[%d]: inputs must be an object' % i)
        bad = [k for k in inputs if k not in PROGRAM_FIELDS]
        if bad:
            raise MixedError('stack[%d]: %s set by the shell, not by a program' % (i, ', '.join(sorted(bad))))
        out.append({'type': t, 'floors': n, 'name': str(p.get('name') or types[t].get('label', t))[:60],
                    'inputs': inputs, 'first': f, 'last': f + n - 1})
        f += n
    total = f - 1
    if user.get('n_floors') is not None and user['n_floors'] != total:
        raise MixedError('the stack has %d floors but n_floors is %d' % (total, user['n_floors']))
    if total > scenario.FIELDS['n_floors']['max']:
        raise MixedError('the stack has %d floors; at most %d' % (total, scenario.FIELDS['n_floors']['max']))
    return out


def shell_user(user, stack):
    """The shell as an ordinary request: the ground-floor program's type supplies
    the defaults of any shell input the request leaves out."""
    u = {k: v for k, v in user.items() if k not in ('stack',) + PROGRAM_FIELDS}
    u['type'] = stack[0]['type']
    u['n_floors'] = sum(p['floors'] for p in stack)
    return u


def program_users(shell_sc, stack):
    """One request per program: every shell input fixed to the resolved shell,
    the program's own inputs from its type's defaults plus its overrides."""
    out = []
    for p in stack:
        u = {k: shell_sc[k] for k in SHELL_FIELDS if k in shell_sc}
        u['type'] = p['type']
        u.update(p['inputs'])
        out.append(u)
    return out


def counts(p, n_floors):
    """How many of each modelled floor the program occupies, e.g. {'M': 2, 'T': 1}."""
    keys = floor_keys(n_floors)
    c = {}
    for f in range(p['first'], p['last'] + 1):
        c[keys[f - 1]] = c.get(keys[f - 1], 0) + 1
    return c


def _rolling(vals, n):
    """Index of the highest mean over n consecutive steps (ending there), and that mean,
    as lib/results.hourly picks the block peak (earliest on a tie)."""
    if len(vals) < n:
        return len(vals) - 1, sum(vals) / len(vals)
    best_i, best = None, None
    for i in range(n - 1, len(vals)):
        m = sum(vals[i - n + 1:i + 1]) / n
        if best is None or m > best:
            best_i, best = i, m
    return best_i, best


def combine(stack, runs):
    """Building results from the program runs (assembled with floor_steps=True),
    in the same order as the stack."""
    n_floors = stack[-1]['last']
    first = runs[0]
    ccounts = [counts(p, n_floors) for p in stack]
    design_days = {}
    for key, dd0 in first['design_days'].items():
        n = dd0['timesteps_per_hour']
        times = dd0['step_times']
        is_htg = dd0['kind'] == 'heating'
        tot = {s: [0.0] * len(times) for s in SERIES}
        per_prog = []
        for p, r, c in zip(stack, runs, ccounts):
            dd = r['design_days'][key]
            if dd['step_times'] != times:
                raise MixedError('program runs report different timesteps for %s' % key)
            mine = [0.0] * len(times)
            for fk, m in c.items():
                st = dd['floors'][fk]['steps']
                for s in SERIES:
                    if s in st:
                        col = tot[s]
                        for t, v in enumerate(st[s]):
                            col[t] += m * v
                mine = [a + m * b for a, b in zip(mine, st['total_w'])]
            per_prog.append(mine)
        ipk, peak = _rolling(tot['total_w'], n)
        win = range(ipk - min(n, ipk + 1) + 1, ipk + 1)

        def at(vals):
            return sum(vals[t] for t in win) / len(win)
        block = {s: (None if (is_htg and s == 'latent_w') else at(tot[s])) for s in SERIES}
        block['total_w'] = peak
        it = max(range(len(times)), key=lambda t: (tot['total_w'][t], -t))
        block.update({'time': times[ipk], 'averaging_minutes': 60 if n > 1 else None,
                      'max_timestep_w': tot['total_w'][it], 'max_timestep_time': times[it]})
        progs = []
        for p, mine in zip(stack, per_prog):
            ip, own = _rolling(mine, n)
            progs.append({'name': p['name'], 'type': p['type'], 'floors': [p['first'], p['last']],
                          'at_building_peak_w': at(mine), 'own_peak_w': own, 'own_peak_time': times[ip]})
        own_sum = sum(x['own_peak_w'] for x in progs)
        design_days[key] = {
            'key': key, 'kind': dd0['kind'], 'block': block, 'programs': progs,
            'sum_of_program_peaks_w': own_sum,
            'diversity': peak / own_sum if own_sum > 0 else None,
            'hourly_means_w': [sum(tot['total_w'][i:i + n]) / len(tot['total_w'][i:i + n])
                               for i in range(0, len(times), n)],
        }
    # Component loads (each zone at its own design peak), floor by floor.
    comps = {'cooling': {}, 'heating': {}}
    for r, c in zip(runs, ccounts):
        byf = r.get('components_by_floor') or {}
        for fk, m in c.items():
            for kind in ('cooling', 'heating'):
                for row, cols in ((byf.get(fk) or {}).get(kind) or {}).items():
                    acc = comps[kind].setdefault(row, {})
                    for col, v in cols.items():
                        acc[col] = acc.get(col, 0.0) + m * v
    return {'design_days': design_days, 'components': comps if any(comps.values()) else None}


# ── Mixed use by share of floor area ────────────────────────────────────────
# A request with `mix` in place of `stack`:
#     {"station": "chicago", "gfa_m2": 16000, "n_floors": 8,
#      "mix": [{"type": "retail", "share": 0.125}, {"type": "office", "share": 0.5},
#              {"type": "hotel", "share": 0.375, "inputs": {...}}]}
# Each use is run once as the whole building (the shared shell with its own
# program inputs). Per design day the runs' timestep totals are weighted by
# share and added, and the peak is the highest one-hour average, as for one run.
# It assumes each use is spread over every floor; `stack` places uses on floors.
# Mirrored in web/core.js blendResults(), which the page uses.

BLEND_FIELDS = ('sensible_w', 'latent_w', 'outdoor_air_w', 'heat_recovery_w', 'supply_air_m3s',
                'outdoor_air_m3s')


def check_mix(user):
    """The mix, validated, as stack-like entries with a `share` (fractions adding up to 1)."""
    mix = user.get('mix')
    if not isinstance(mix, list) or not mix:
        raise MixedError('mix must list at least one use with its share of the floor area')
    types = scenario.load_archetypes()['types']
    out, seen = [], set()
    for i, p in enumerate(mix):
        if not isinstance(p, dict):
            raise MixedError('mix[%d] must be an object' % i)
        t, s = p.get('type'), p.get('share')
        if t not in types:
            raise MixedError('mix[%d]: unknown building type %r' % (i, t))
        if t in seen:
            raise MixedError('mix[%d]: %s is listed twice' % (i, t))
        seen.add(t)
        if isinstance(s, bool) or not isinstance(s, (int, float)) or not 0 < s <= 1:
            raise MixedError('mix[%d]: share must be a fraction above 0 and at most 1' % i)
        inputs = p.get('inputs') or {}
        if not isinstance(inputs, dict):
            raise MixedError('mix[%d]: inputs must be an object' % i)
        bad = [k for k in inputs if k not in PROGRAM_FIELDS]
        if bad:
            raise MixedError('mix[%d]: %s set by the shell, not by a use' % (i, ', '.join(sorted(bad))))
        out.append({'type': t, 'share': float(s), 'inputs': inputs,
                    'name': str(p.get('name') or types[t].get('label', t))[:60]})
    total = sum(p['share'] for p in out)
    if abs(total - 1) > 1e-6:
        raise MixedError('shares add up to %.4f; they must add up to 1' % total)
    return out


def mix_shell_user(user, mix):
    u = {k: v for k, v in user.items() if k not in ('mix',) + PROGRAM_FIELDS}
    u['type'] = mix[0]['type']
    return u


def blend(mix, runs):
    """Building results from whole-building runs of each use (same order as mix)."""
    first = runs[0]
    design_days = {}
    for key, d0 in first['design_days'].items():
        profs = [r['design_days'][key]['profile'] for r in runs]
        if any(len(p) != len(profs[0]) for p in profs):
            raise MixedError('use runs report different timesteps for %s' % key)
        n = max(1, int(round(len(profs[0]) / 24.0)))
        tot = [sum(m['share'] * p[t][1] for m, p in zip(mix, profs)) for t in range(len(profs[0]))]
        ipk, peak = _rolling(tot, n)
        win = range(max(0, ipk - n + 1), ipk + 1)
        block = {'total_w': peak, 'time': profs[0][ipk][0]}
        for f in BLEND_FIELDS:
            vals = [r['design_days'][key]['block'].get(f) for r in runs]
            block[f] = None if all(v is None for v in vals) else sum(
                m['share'] * v for m, v in zip(mix, vals) if v is not None)
        uses = [m['share'] * sum(p[t][1] for t in win) / len(win) for m, p in zip(mix, profs)]
        design_days[key] = {'key': key, 'kind': d0['kind'], 'block': block,
                            'uses': [{'name': m['name'], 'type': m['type'], 'share': m['share'], 'at_peak_w': u}
                                     for m, u in zip(mix, uses)],
                            'profile': [[profs[0][t][0], v] for t, v in enumerate(tot)]}
    groups = None
    if all(r.get('component_groups') for r in runs):
        groups = {'cooling': {}, 'heating': {}}
        for m, r in zip(mix, runs):
            for kind in ('cooling', 'heating'):
                for c, v in (r['component_groups'].get(kind) or {}).items():
                    groups[kind][c] = groups[kind].get(c, 0.0) + m['share'] * v
    return {'design_days': design_days, 'component_groups': groups}
