"""ASHRAE 169 climate zones and stand-in stations for the global location list.

Every number here is read from a station's .stat file or is a zone threshold
from the cited table; nothing is estimated.

Thermal zone (0-8): 2021 IECC Table C301.3, Thermal Climate Zone Definitions,
which the 2021 IECC took from ANSI/ASHRAE Standard 169-2013. The inch-pound
criteria use HDD65F and CDD50F; the SI columns (HDD18C, CDD10C) are their
conversions, so the 18.3 C / 10 C degree days the .stat files report from the
ASHRAE Handbook are the matching quantities.

Moisture letter (A/B/C): the 169 moisture tests need monthly precipitation,
which these files do not carry. The letter is therefore taken from the .stat
file's own ASHRAE zone where it gives one, and otherwise from its Koppen
class (Koppen group B = dry, else A); zones 7 and 8 carry no letter.
"""
import re

ZONE_SOURCE = ('Thermal zone: 2021 IECC Table C301.3 (from ANSI/ASHRAE 169-2013), computed from the '
               '.stat file\'s ASHRAE Handbook degree days (HDD 18.3 C, CDD 10 C). Moisture letter: the '
               '.stat file\'s ASHRAE zone, else its Koppen class.')
ZONE_VERIFY = True   # thresholds read from a reproduction of Table C301.3, not the standard itself

# (zone, test) in order; first match wins. cdd = CDD10C, hdd = HDD18C (18.3 C base).
_THERMAL = [
    (0, lambda cdd, hdd: cdd > 6000),
    (1, lambda cdd, hdd: cdd > 5000),
    (2, lambda cdd, hdd: cdd > 3500),
    (3, lambda cdd, hdd: hdd <= 2000),
    (4, lambda cdd, hdd: hdd <= 3000),
    (5, lambda cdd, hdd: hdd <= 4000),
    (6, lambda cdd, hdd: hdd <= 5000),
    (7, lambda cdd, hdd: hdd <= 7000),
    (8, lambda cdd, hdd: True),
]


def thermal_zone(cdd10, hdd18):
    if cdd10 is None or hdd18 is None:
        return None
    for z, test in _THERMAL:
        if test(cdd10, hdd18):
            return z


def parse_stat_climate(text):
    """Degree days, the file's own ASHRAE zone and the Koppen class from .stat text."""
    out = {'cdd10': None, 'hdd18': None, 'zone_file': None, 'koppen': None}
    m = re.search(r'(\d+) annual \(standard\) cooling degree-days \(10', text)
    if m:
        out['cdd10'] = int(m.group(1))
    m = re.search(r'(\d+) annual \(standard\) heating degree-days \(18\.3', text)
    if m:
        out['hdd18'] = int(m.group(1))
    m = re.search(r'Climate type "([0-9][A-C]?)" \(ASHRAE', text)
    if m:
        out['zone_file'] = m.group(1)
    m = re.search(r'Climate type "([A-Za-z]+)" \(K', text)
    if m:
        out['koppen'] = m.group(1)
    return out


def zone169(cdd10, hdd18, zone_file=None, koppen=None):
    """{'zone': '4A', 'number': 4, 'letter': 'A', 'letter_from': ...} or None."""
    n = thermal_zone(cdd10, hdd18)
    if n is None:
        return None
    if n >= 7:
        letter, how = '', 'none for zones 7-8'
    else:
        letter = zone_file[1:] if zone_file and len(zone_file) > 1 else ''
        how = '.stat ASHRAE zone'
        if not letter and koppen:
            letter, how = ('B' if koppen[0] == 'B' else 'A'), '.stat Koppen class'
        if not letter:
            how = 'unknown'
    return {'zone': '%d%s' % (n, letter), 'number': n, 'letter': letter, 'letter_from': how}


# Design conditions compared when choosing a stand-in (deg C, from the .ddy).
COMPARE = [('htg_99.6', 'max_db_c', 'heating 99.6% dry-bulb'),
           ('clg_db_0.4', 'max_db_c', 'cooling 0.4% dry-bulb'),
           ('clg_dp_0.4', 'humidity_value', 'cooling 0.4% dew point')]


def design_summary(ddy):
    dd = ddy['design_days']
    return {key + ':' + fld: dd[key][fld] for key, fld, _ in COMPARE if key in dd}


def standin(loc, trained):
    """The trained station to use for instant estimates at `loc`.

    Only stations in the same thermal zone number qualify (none for a zone no
    trained station covers). Among them a matching moisture letter comes
    first, then the smallest summed difference in the COMPARE conditions.
    Returns {'id', 'diffs': {label: loc minus station, deg C}, 'same_letter'} or None.
    """
    best = None
    for t in trained:
        if t['zone169']['number'] != loc['zone169']['number']:
            continue
        diffs, total = {}, 0.0
        for key, fld, label in COMPARE:
            k = key + ':' + fld
            a, b = loc['design'].get(k), t['design'].get(k)
            if a is None or b is None:
                total = None
                break
            diffs[label] = round(a - b, 1)
            total += abs(a - b)
        if total is None:
            continue
        same = t['zone169']['letter'] == loc['zone169']['letter']
        rank = (0 if same else 1, total)
        if best is None or rank < best[0]:
            best = (rank, {'id': t['id'], 'diffs': diffs, 'same_letter': same})
    return best[1] if best else None
