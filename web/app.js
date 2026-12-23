// ── Peak Load Tool UI ────────────────────────────────────────────────────────
// Inputs are SI (the engine's units); every value also shows its IP equivalent.
// Results come from one of two sources, always labelled:
//   EnergyPlus run    — EnergyPlus 25.2 in this browser (ep-browser.js: WebAssembly
//                       engine + the engine's own Python under Pyodide)
//   Surrogate         — EnergyPlus-trained model in data/loads-surrogate.js (option B)
// The page has two tabs: Summary (peaks, design-day charts, load breakdown,
// sensitivity, plant cost) and Detailed data (everything else).
(function () {
  'use strict';
  var D = window.LOADS_DATA, C = window.LoadsCore;
  // Trained models: a small index is loaded with the page; each model's file
  // (data/surrogates/<type>__<station>.js) is loaded the first time it's needed.
  var SUR_INDEX = (window.LOADS_SURROGATE && (window.LOADS_SURROGATE.index || window.LOADS_SURROGATE.models)) || {};
  var SUR = window.LOADS_SURROGATE_MODELS = window.LOADS_SURROGATE_MODELS ||
    ((window.LOADS_SURROGATE && window.LOADS_SURROGATE.models) || {});
  var SUR_LOADING = {};
  // Global locations (data/loads-locations.js, from engine/fetch_weather_global.py):
  // every DOE weather station with ASHRAE design days, with its ASHRAE 169 zone
  // and, when it has no trained model of its own, the trained station that
  // stands in for instant estimates (same thermal zone, closest design
  // conditions). EnergyPlus always runs with the location's own design days.
  var LL = window.LOADS_LOCATIONS || {rows: [], compare: []};
  var LOC = {}, LOC_BY_LABEL = {};
  LL.rows.forEach(function (r) {
    var o = {id: r[0], label: r[1], country: r[2], lat: r[3], lon: r[4], zone: r[5], standin: r[6], diffs: r[7], trained: !!r[8]};
    LOC[o.id] = o; LOC_BY_LABEL[o.label.toLowerCase()] = o.id;
  });
  // The trained station whose models answer for a location (itself if trained).
  function modelStation(id) { var l = LOC[id]; return !l || l.trained ? id : l.standin; }
  function standinOf(id) { var l = LOC[id]; return l && !l.trained && l.standin ? l : null; }
  // A southern-hemisphere location estimated with a northern model: mirror the
  // building north-south first (core.js mirrorNS).
  function needsMirror(id) { var l = LOC[id], m = l && LOC[modelStation(id)]; return !!(l && m && l.lat < 0 && m.lat >= 0); }
  function ms(sc) { return needsMirror(sc.station || S.station) ? C.mirrorNS(sc) : sc; }
  // A building-type model if one was trained, else the shared model for the station.
  function modelKeyFor(type, station) {
    station = modelStation(station);
    if (!station) return null;
    var k = type + '|' + station;
    if (SUR_INDEX[k] || SUR[k]) return k;
    k = 'unified|' + station;
    return (SUR_INDEX[k] || SUR[k]) ? k : null;
  }
  function loadModel(key) {
    if (SUR[key] || !SUR_INDEX[key] || SUR_LOADING[key]) return;
    SUR_LOADING[key] = true;
    var s = document.createElement('script');
    s.src = 'data/surrogates/' + key.replace('|', '__') + '.js' + (window.LOADS_BUILD ? '?v=' + window.LOADS_BUILD : '');
    s.onload = function () { render(); };
    s.onerror = function () { SUR_LOADING[key] = 'error'; render(); };
    document.head.appendChild(s);
  }
  var STORE_KEY = 'peak-load-tool.v2';

  // ── Units ───────────────────────────────────────────────────────────────
  // Inputs are stored in SI (the engine's units). In IP mode they are shown
  // and typed in IP and converted on entry. k, off: ip = si * k + off; dp: IP
  // decimals shown in the input box.
  var UNITS = {
    'm2': {si: 'm²', ip: 'ft²', k: 10.7639, dp: 0},
    'm': {si: 'm', ip: 'ft', k: 3.28084, dp: 1},
    'W/m2-K': {si: 'W/m²·K', ip: 'Btu/h·ft²·°F', k: 0.17611, dp: 3},
    'C': {si: '°C', ip: '°F', k: 1.8, off: 32, dp: 1},
    'L/s-person': {si: 'L/s·person', ip: 'cfm/person', k: 2.11888, dp: 1},
    'L/s-m2': {si: 'L/s·m²', ip: 'cfm/ft²', k: 0.19685, dp: 3},
    'W/m2': {si: 'W/m²', ip: 'W/ft²', k: 1 / 10.7639, dp: 2},
    'm2/person': {si: 'm²/person', ip: 'ft²/person', k: 10.7639, dp: 0},
    'W/m-K': {si: 'W/m·K', ip: 'Btu/h·ft·°F', k: 0.57779, dp: 3},
    'W/(L/s)': {si: 'W per L/s', ip: 'W per cfm', k: 1 / 2.11888, dp: 3}
  };
  function isIP() { return S.units !== 'si'; }
  // Arrow-key / spinner step in the shown units: the SI step converted and
  // rounded to 1, 2 or 5 × 10^n (never "any", which steps by whole units and
  // jumps small values straight to their min or max).
  function niceStep(x) {
    var p = Math.pow(10, Math.floor(Math.log10(x))), m = x / p;
    return +((m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p).toPrecision(1);
  }
  function dispStep(unit, step) {
    var u = UNITS[unit];
    if (!isIP() || !u || !(step > 0)) return step;
    return Math.max(niceStep(step * u.k), Math.pow(10, -u.dp));
  }
  function toIP(unit, v) { var u = UNITS[unit]; return v * u.k + (u.off || 0); }
  function fromIP(unit, v) { var u = UNITS[unit]; return (v - (u.off || 0)) / u.k; }
  // Value as shown in an input box, in the selected system.
  function toDisp(unit, v) {
    if (v === null || v === undefined || v === '' || typeof v !== 'number' && isNaN(+v)) return v;
    if (!UNITS[unit] || !isIP()) return typeof v === 'number' ? +v.toFixed(4) : v;
    return +toIP(unit, +v).toFixed(UNITS[unit].dp);
  }
  function fromDisp(unit, v) { return UNITS[unit] && isIP() ? fromIP(unit, v) : v; }
  function unitLabel(unit) {
    var u = UNITS[unit];
    if (!u) return unit === '-' || unit === 'deg' || unit === 'bool' ? '' : unit;
    return isIP() ? u.ip : u.si;
  }
  // The same value in the other system, shown under the input.
  function otherUnits(unit, v) {
    var u = UNITS[unit];
    if (!u || v === null || v === undefined || v === '') return '';
    return isIP() ? fmt(+v, u.dp + 1) + ' ' + u.si : fmt(toIP(unit, +v), u.dp) + ' ' + u.ip;
  }
  // Results. Cooling: tons (IP) or kW; heating: MBH (IP) or kW.
  function capC(w) { return isIP() ? tons(w) : w / 1000; }
  function capH(w) { return isIP() ? mbh(w) : w / 1000; }
  function uC() { return isIP() ? 'tons' : 'kW'; }
  function uH() { return isIP() ? 'MBH' : 'kW'; }
  function temp(c, dp) { return isIP() ? fmt(c * 1.8 + 32, dp) + ' °F' : fmt(c, dp) + ' °C'; }
  function area(m2) { return isIP() ? fmt(m2 * C.FT2_PER_M2, 0) + ' ft²' : fmt(m2, 0) + ' m²'; }
  // Plant rates are stored per ton and per MBH; in SI they are shown per kW.
  function rateToDisp(kind, r) {
    if (r === '' || r === undefined || isIP()) return r;
    return +(kind === 'cooling' ? r / C.KW_PER_TON : r * C.MBH_PER_KW).toFixed(2);
  }
  function rateFromDisp(kind, r) {
    if (r === '' || isNaN(parseFloat(r)) || isIP()) return r;
    return kind === 'cooling' ? parseFloat(r) * C.KW_PER_TON : parseFloat(r) / C.MBH_PER_KW;
  }

  // ── Input layout ────────────────────────────────────────────────────────
  // [key, label, unit, step]. Groups marked `open` start expanded. The
  // ventilation fields that don't apply to the building type (62.1 rates for
  // labs and healthcare, air changes for the rest) move to Advanced.
  var GROUPS = [
    {title: 'Size and shape', open: true, fields: [
      ['gfa_m2', 'Gross floor area', 'm2', 100],
      ['n_floors', 'Floors above grade', '-', 1],
      ['aspect_ratio', 'Plan aspect ratio (length ÷ width)', '-', 0.1],
      ['north_axis_deg', 'Rotation of long axis from east (°)', 'deg', 5]]},
    {title: 'Envelope', open: true, fields: [
      ['wwr', 'Window-to-wall ratio', '-', 0.01],
      ['win_u', 'Window U-factor (assembly)', 'W/m2-K', 0.05],
      ['shgc', 'Window SHGC', '-', 0.01],
      ['overhang_pf', 'Overhang projection factor', '-', 0.05],
      ['wall_u', 'Wall U-factor (assembly)', 'W/m2-K', 0.01],
      ['roof_u', 'Roof U-factor (assembly)', 'W/m2-K', 0.01]]},
    {title: 'People, lighting and equipment', open: true, fields: [
      ['m2_per_person', 'Floor area per person', 'm2/person', 0.5],
      ['lpd_w_m2', 'Lighting power density', 'W/m2', 0.1],
      ['epd_w_m2', 'Equipment power density', 'W/m2', 0.5]]},
    {title: 'Ventilation and air leakage', open: true, fields: [
      ['oa_per_person_ls', 'Outdoor air per person (Rp)', 'L/s-person', 0.1],
      ['oa_per_area_ls_m2', 'Outdoor air per area (Ra)', 'L/s-m2', 0.01],
      ['oa_ach', 'Outdoor air by air changes', '1/h', 0.5],
      ['erv_sensible_eff', 'Heat recovery, sensible effectiveness', '-', 0.05],
      ['erv_latent_eff', 'Heat recovery, latent effectiveness', '-', 0.05],
      ['infiltration_ach', 'Infiltration (whole building)', '1/h', 0.01]]},
    {title: 'Schedule and controls', open: false, fields: [
      ['occ_start_h', 'Occupied from (hour)', 'h', 1],
      ['occ_hours', 'Occupied hours per day', 'h', 1],
      ['occ_days_per_week', 'Occupied days per week (annual energy)', 'days', 1],
      ['hvac_start_before_occ_h', 'Systems start before occupancy', 'h', 1],
      ['oa_unoccupied_fraction', 'Outdoor air when unoccupied (fraction of design)', '-', 0.05],
      ['t_heat_c', 'Heating setpoint (occupied)', 'C', 0.5],
      ['t_cool_c', 'Cooling setpoint (occupied)', 'C', 0.5],
      ['setback_heat_c', 'Heating setback (blank = none)', 'C', 0.5],
      ['setup_cool_c', 'Cooling setup (blank = none)', 'C', 0.5]]},
    {title: 'Advanced', open: false, fields: [
      ['floor_to_floor_m', 'Floor-to-floor height', 'm', 0.05],
      ['perimeter_depth_m', 'Perimeter zone depth', 'm', 0.1],
      ['slab_f_factor_w_mk', 'Slab-on-grade F-factor', 'W/m-K', 0.01],
      ['thermal_mass', 'Concrete floor slabs (thermal mass)', 'bool'],
      ['activity_w_per_person', 'Metabolic rate (total)', 'W/person', 5],
      ['unoccupied_internal_fraction', 'Lights/equipment when unoccupied', '-', 0.05],
      ['cooling_supply_air_c', 'Cooling supply air temperature', 'C', 0.1],
      ['heating_supply_air_c', 'Heating supply air temperature', 'C', 0.5],
      ['cooling_sizing_factor', 'Cooling sizing factor', '-', 0.05],
      ['heating_sizing_factor', 'Heating sizing factor', '-', 0.05]]}
  ];
  var VENT_6201 = ['oa_per_person_ls', 'oa_per_area_ls_m2'];

  // Plant types for costing. Labels only: the rates are the user's own.
  var PLANTS = {
    cooling: ['Air-cooled chiller', 'Water-cooled chiller plant', 'Packaged rooftop (DX)', 'Air-source heat pump', 'Other'],
    heating: ['Condensing gas boiler', 'Electric boiler', 'Air-source heat pump', 'Other']
  };

  // Names for surrogate features (used in out-of-range warnings).
  var FEATURE_LABELS = {
    ext_wall_m2_per_m2: 'Exterior wall area per floor area', window_m2_per_m2: 'Window area per floor area',
    wall_ua_per_m2: 'Opaque wall UA per floor area', window_ua_per_m2: 'Window UA per floor area',
    roof_ua_per_m2: 'Roof UA per floor area', slab_fp_per_m2: 'Slab F×perimeter per floor area',
    infiltration_m3h_per_m2: 'Infiltration per floor area', solar_aperture_per_m2: 'Solar aperture (SHGC × window) per floor area',
    shaded_aperture_per_m2: 'Overhang-shaded aperture', oa_ls_m2: 'Outdoor air L/s·m²',
    oa_after_sensible_hr: 'Outdoor air after sensible recovery', oa_after_latent_hr: 'Outdoor air after latent recovery',
    lpd_w_m2: 'Lighting W/m²', epd_w_m2: 'Equipment W/m²', people_per_m2: 'Occupant density',
    t_cool_c: 'Cooling setpoint', t_heat_c: 'Heating setpoint', core_fraction: 'Core fraction of floor plate',
    orient_cos2: 'Orientation', orient_sin2: 'Orientation', aspect_ratio: 'Aspect ratio'
  };

  // Design inputs swept in the sensitivity chart, over the trained design space.
  var SWEEP_LABELS = {
    wwr: 'Window-to-wall ratio', wall_u: 'Wall U', roof_u: 'Roof U', win_u: 'Window U', shgc: 'SHGC',
    overhang_pf: 'Overhang PF', m2_per_person: 'Area per person', lpd_w_m2: 'Lighting power',
    epd_w_m2: 'Equipment power', oa_multiplier: 'Outdoor air (× 62.1 rate)', oa_ach: 'Outdoor air ACH',
    erv_sensible_eff: 'ERV sensible eff.',
    erv_latent_eff: 'ERV latent eff.', infiltration_ach: 'Infiltration', t_cool_c: 'Cooling setpoint',
    t_heat_c: 'Heating setpoint', n_floors: 'Floors (same GFA)', aspect_ratio: 'Aspect ratio',
    north_axis_deg: 'Orientation (0° vs 90°)'
  };

  // Measure groups for the ranked list: each input belongs to one.
  // Window area changes both conduction and sun; it is listed as solar for
  // cooling and as conduction for heating (no sun at the heating peak).
  var MEASURE_GROUPS = [['light', 'Lighting'], ['internal', 'Internal loads'], ['hvac', 'HVAC'], ['vent', 'Ventilation & infiltration'],
    ['cond', 'Envelope, conduction'], ['solar', 'Envelope, solar']];
  var MEASURE_GROUP = {lpd_w_m2: 'light', epd_w_m2: 'internal', m2_per_person: 'internal',
    erv_sensible_eff: 'hvac', erv_latent_eff: 'hvac', t_cool_c: 'hvac', t_heat_c: 'hvac', hvac_start_before_occ_h: 'hvac',
    oa_multiplier: 'vent', oa_ach: 'vent', infiltration_ach: 'vent',
    win_u: 'cond', wall_u: 'cond', roof_u: 'cond', aspect_ratio: 'cond', n_floors: 'cond',
    shgc: 'solar', overhang_pf: 'solar', north_axis_deg: 'solar'};
  function measureGroup(key, heating) { return key === 'wwr' ? (heating ? 'cond' : 'solar') : MEASURE_GROUP[key] || 'cond'; }
  function measureLegend() {
    return '<ul class="mg-key" aria-label="Measure groups">' + MEASURE_GROUPS.map(function (g) {
      return '<li><i class="mg-' + g[0] + '"></i>' + esc(g[1]) + '</li>'; }).join('') + '</ul>';
  }

  var DD_LABEL = {
    'htg_99.6': 'Heating 99.6%', 'htg_99': 'Heating 99%',
    'clg_db_0.4': 'Cooling 0.4% DB/MCWB', 'clg_db_1': 'Cooling 1% DB/MCWB', 'clg_db_2': 'Cooling 2% DB/MCWB',
    'clg_dp_0.4': 'Dehum. 0.4% DP/MCDB', 'clg_dp_1': 'Dehum. 1% DP/MCDB', 'clg_dp_2': 'Dehum. 2% DP/MCDB'
  };

  var COMP_LABEL = {
    people: 'People', lighting: 'Lighting', equipment: 'Equipment', window_solar: 'Windows, solar',
    window_conduction: 'Windows, conduction', walls: 'Walls', roof: 'Roof', ground_floor: 'Ground floor (slab)',
    infiltration: 'Infiltration', internal_mass: 'Internal mass (slabs, partitions)',
    ventilation: 'Ventilation (outdoor air)', heat_recovery: 'Heat recovery'
  };
  // Pie slices for the breakdown; each has a fixed colour (--s-<key> in styles.css).
  var SLICE_OF = {people: 'people', lighting: 'lighting', equipment: 'equipment', window_solar: 'window_solar',
    window_conduction: 'window_conduction', walls: 'envelope', roof: 'envelope', ground_floor: 'envelope',
    infiltration: 'infiltration', internal_mass: 'other', ventilation: 'ventilation', heat_recovery: 'heat_recovery'};
  var SLICE_ORDER = ['ventilation', 'window_solar', 'window_conduction', 'envelope', 'infiltration', 'people', 'lighting',
    'equipment', 'other', 'heat_recovery'];
  var SLICE_LABEL = {ventilation: 'Ventilation (outdoor air)', window_solar: 'Windows, sun', window_conduction: 'Windows, heat through glass',
    envelope: 'Walls, roof and floor', infiltration: 'Air leakage', people: 'People', lighting: 'Lighting', equipment: 'Equipment',
    other: 'Heat stored in the structure', heat_recovery: 'Heat recovery'};

  // ── State ───────────────────────────────────────────────────────────────
  var S = {type: 'office', station: 'chicago', czOverride: null, coolPct: '0.4', heatPct: '99.6',
    sc: null, prov: null, verify: null, defaults: null, baseline: null, ep: null, open: {}, tzLoad: 'cooling',
    tab: 'summary', bdMode: 'abs', showSources: false, units: 'ip',
    plant: {cooling: PLANTS.cooling[0], heating: PLANTS.heating[0]}, rates: {cooling: {}, heating: {}},
    epSens: null, epSensRunning: null, epSensError: null,
    opt: {clg: '', htg: '', levers: {}, result: null, showLevers: false},
    energy: {cop: '', heatSource: 'gas', heatEff: '', sfp: '', efElec: '', efGas: ''}, annual: null, annualRunning: false, annualError: null,
    engine: null, running: false, runError: null, custom: {}, rebuild: false, compare: [], cmpAll: false, hiddenMeasures: {}, infFacade: null,
    sys: {vavMin: '', lossC: '', lossH: ''}, campus: {station: null, list: [], ep: {}, running: null, error: null},
    mix: null, mixEp: {}, adv: false, setup: {station: '', gfa: '', floors: '', type: ''}, setupDone: false};

  // Design-day tables of global stations, fetched when first shown.
  var GDD = {}, GDD_LOADING = {};
  function loadGlobalDD(id) {
    if (GDD[id] || GDD_LOADING[id] || !LOC[id] || LOC[id].trained) return;
    GDD_LOADING[id] = true;
    fetch('engine/weather/global/' + encodeURIComponent(id) + '.json' + (window.LOADS_BUILD ? '?v=' + window.LOADS_BUILD : ''))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j) { GDD[id] = j; render(); } else GDD_LOADING[id] = 'error'; },
        function () { GDD_LOADING[id] = 'error'; });
  }
  function stationById(id) {
    for (var i = 0; i < D.stations.length; i++) if (D.stations[i].id === id) return D.stations[i];
    var l = LOC[id];
    if (l) {
      var g = GDD[id];
      return {id: l.id, label: l.label, lat: l.lat, lon: l.lon, climate_zone_stat: l.zone, global: true, file: l.id,
        design_days: g && g.design_days_ui, design_source: g && g.design_source, elev_m: g && g.elevation_m};
    }
    return D.stations[0];
  }
  function okStationId(id) { return !!id && (!!LOC[id] || D.stations.some(function (x) { return x.id === id; })); }
  // Location picker: type to search all locations (a datalist of their labels).
  function locationField(idAttr, cur, typed) {
    var ok = cur && okStationId(cur), l = ok && (LOC[cur] || stationById(cur));
    return '<input id="' + idAttr + '" class="loc-in' + (!ok && typed ? ' bad' : '') + '" list="loc-list" autocomplete="off" spellcheck="false" ' +
      'placeholder="Type a city or airport" aria-label="Location: type to search ' + (LL.rows.length || D.stations.length) + ' weather stations" value="' +
      esc(ok ? l.label : (typed || '')) + '">';
  }
  function locationList() {
    if (document.getElementById('loc-list')) return;
    var dl = document.createElement('datalist'); dl.id = 'loc-list';
    var rows = LL.rows.length ? LL.rows.map(function (r) { return r[1]; }) : D.stations.map(function (x) { return x.label; });
    dl.innerHTML = rows.map(function (t) { return '<option value="' + esc(t) + '">'; }).join('');
    document.body.appendChild(dl);
  }
  function locationIdFor(text) {
    var t = String(text || '').trim().toLowerCase();
    if (LOC_BY_LABEL[t]) return LOC_BY_LABEL[t];
    var hit = D.stations.filter(function (x) { return x.label.toLowerCase() === t; })[0];
    return hit ? hit.id : null;
  }

  function envZones() {
    return Object.keys(D.archetypes.envelope_by_climate_zone).filter(function (k) { return k[0] !== '_'; });
  }

  // The envelope defaults follow the station's climate zone (from its .stat
  // file) unless the user overrides it under Advanced.
  function stationZone() {
    var z = stationById(S.station).climate_zone_stat;
    // "7" for "7A"; zone 0 is kept (core.js defaults uses zone 1 values, labelled).
    return envZones().indexOf(z) >= 0 || z.charAt(0) === '0' ? z : z.charAt(0);
  }

  function resetScenario() {
    var zone = S.czOverride || stationZone();
    var keep = S.sc ? {gfa_m2: S.sc.gfa_m2, n_floors: S.sc.n_floors, aspect_ratio: S.sc.aspect_ratio,
      north_axis_deg: S.sc.north_axis_deg} : null;
    var d = C.defaults(D, S.type, zone);
    S.sc = d.scenario; S.prov = d.provenance; S.verify = d.verify; S.defaults = JSON.parse(JSON.stringify(d.scenario));
    if (keep) Object.keys(keep).forEach(function (k) { S.sc[k] = keep[k]; });
    S.sc.station = S.station;
  }

  // ── Mixed use (share of floor area) ─────────────────────────────────────
  // S.mix is null for one use, else {uses: [{type, share (%), prog}], active, open}.
  // S.sc always holds the shared shell plus the ACTIVE use's program inputs,
  // so the input sections edit that use; the others keep theirs in `prog`.
  // Each use is the whole building as that use; results are blended by share
  // (core.js blendResults, mirrored in engine/lib/mixed.py blend).
  var PROGRAM_FIELDS = ['m2_per_person', 'activity_w_per_person', 'lpd_w_m2', 'epd_w_m2', 'unoccupied_internal_fraction',
    'occ_start_h', 'occ_hours', 'occ_days_per_week', 't_heat_c', 't_cool_c', 'setback_heat_c', 'setup_cool_c',
    'oa_per_person_ls', 'oa_per_area_ls_m2', 'oa_ach', 'oa_unoccupied_fraction', 'hvac_start_before_occ_h',
    'erv_sensible_eff', 'erv_latent_eff', 'cooling_supply_air_c', 'heating_supply_air_c'];   // engine/lib/mixed.py
  var USE_COLORS = ['#1D5FB4', '#B4500F', '#5B6B7B', '#2E8B57', '#7B4FB0', '#13A3A3', '#8A6D1E', '#C23B3B', '#D45B9A'];
  function progOf(sc) { var o = {}; PROGRAM_FIELDS.forEach(function (k) { if (k in sc) o[k] = sc[k]; }); return o; }
  function typeDefaults(type) { return C.defaults(D, type, S.czOverride || stationZone()); }
  function typeLabel(t) { return D.archetypes.types[t] ? D.archetypes.types[t].label : t; }
  var SHORT_LABEL = {hotel: 'Hotel', higher_ed: 'Higher ed', lab: 'Lab', school: 'School', sports: 'Sports', stadium: 'Stadium'};
  function shortLabel(t) { return SHORT_LABEL[t] || typeLabel(t).split(/ [(\/]/)[0]; }
  function syncActive() { if (S.mix && S.sc && S.mix.uses[S.mix.active]) S.mix.uses[S.mix.active].prog = progOf(S.sc); }
  function mixEmpty() { return !!(S.mix && !S.mix.uses.length); }
  // Make use i the one the input sections edit (its type's defaults and its program inputs).
  function loadUse(i) {
    var u = S.mix.uses[i];
    S.mix.active = i; setActiveType(u.type);
    Object.keys(u.prog).forEach(function (k) { S.sc[k] = u.prog[k]; });
    S.sc.type = u.type; S.custom = {}; S.rebuild = true;
  }
  function useScenario(i) {
    var u = S.mix.uses[i], sc = JSON.parse(JSON.stringify(S.sc));
    if (i !== S.mix.active) Object.keys(u.prog).forEach(function (k) { sc[k] = u.prog[k]; });
    sc.type = u.type;
    return sc;
  }
  function setActiveType(type) {
    var d = typeDefaults(type);
    S.type = type; S.prov = d.provenance; S.verify = d.verify; S.defaults = JSON.parse(JSON.stringify(d.scenario));
  }
  function switchUse(i) {
    if (!S.mix || i === S.mix.active || !S.mix.uses[i]) return;
    syncActive();
    loadUse(i);
  }
  function newUse(type, share) { return {type: type, share: share, prog: progOf(typeDefaults(type).scenario)}; }
  // Shares stay at 100%: moving one rescales the others in proportion.
  function setShare(i, v) {
    var us = S.mix.uses, rest = 0;
    if (us.length === 1) { us[0].share = 100; return; }
    v = Math.max(0, Math.min(100, v));
    us.forEach(function (u, j) { if (j !== i) rest += u.share; });
    us.forEach(function (u, j) { if (j !== i) u.share = rest > 0 ? u.share * (100 - v) / rest : (100 - v) / (us.length - 1); });
    us[i].share = v;
  }
  // The first use takes 100%; each one added takes an equal share and the others rescale.
  function addUse(type) {
    syncActive();
    var n = S.mix.uses.length, s = 100 / (n + 1);
    S.mix.uses.forEach(function (u) { u.share = u.share * (100 - s) / 100; });
    S.mix.uses.push(newUse(type, s));
    if (n === 0) loadUse(0);
  }
  function removeUse(i) {
    syncActive();
    var us = S.mix.uses, gone = us[i].share, a = S.mix.active;
    us.splice(i, 1);
    var rest = 100 - gone;
    us.forEach(function (u) { u.share = rest > 0 ? u.share * 100 / rest : 100 / us.length; });
    if (!us.length) { S.mix.active = -1; S.rebuild = true; return; }     // back to a blank split
    loadUse(a === i ? 0 : (a > i ? a - 1 : a));
  }
  // Each use's result: EnergyPlus when every use has a run matching its
  // current inputs (so the blend is all one source), else the instant estimates.
  function useResults() {
    syncActive();
    var scs = S.mix.uses.map(function (u, i) { return useScenario(i); });
    var allEp = S.mix.uses.every(function (u, i) { var e = S.mixEp[u.type]; return e && e.hash === scenarioHash(scs[i]); });
    return S.mix.uses.map(function (u, i) { return {u: u, i: i, sc: scs[i], res: resultFor(scs[i], allEp ? S.mixEp[u.type] : null)}; });
  }
  function currentResult() {
    if (!S.mix) return resultFor(S.sc, S.ep);
    if (mixEmpty()) return {source: 'none', reason: 'no-uses'};
    var parts = useResults(), bad = parts.filter(function (p) { return p.res.source === 'none'; })[0];
    if (bad) { var r = Object.assign({}, bad.res); r.mixUse = bad.u.type; return r; }
    var live = parts.filter(function (p) { return p.u.share > 0; });
    var out = C.blendResults(live.map(function (p) { return {result: p.res, share: p.u.share / 100}; }));
    var fails = parts.filter(function (p) { return p.res.failed; }).map(function (p) { return Object.assign({type: p.u.type}, p.res.failed); });
    if (fails.length) out.failed = fails.reduce(function (a, b) { return b.worst > a.worst ? b : a; });
    var hos = parts.map(function (p) { return p.res.model && p.res.model.holdout; }).filter(Boolean);
    out.worstHoldout = hos.length ? Math.max.apply(null, hos.map(function (h) { return h.worst_governing_p95_pct || 0; })) : null;
    out.parts = live;
    return out;
  }

  // ── Project setup bar: four entries asked each time the tool opens ──────
  // S.setup holds what was typed; S.setupDone once all four are valid.
  function setupValid(s) {
    return !!(s.station && okStationId(s.station) && parseFloat(s.gfa) > 0 &&
      parseInt(s.floors, 10) >= 1 && (s.type === 'mixed' || D.archetypes.types[s.type]));
  }
  function setupFromState() {
    S.setup = {station: S.station, gfa: S.sc ? +toDisp('m2', S.sc.gfa_m2).toFixed(0) : '', floors: S.sc ? S.sc.n_floors : '',
      type: S.mix ? 'mixed' : S.type};
  }
  function applySetup(changed) {
    var s = S.setup, first = !S.setupDone;
    var gfa = isIP() ? parseFloat(s.gfa) / UNITS.m2.k : parseFloat(s.gfa), nf = parseInt(s.floors, 10);
    if (first || changed === 'station' || changed === 'type') {
      var prevMix = S.mix;
      S.station = s.station; S.czOverride = first ? null : S.czOverride;
      if (s.type === 'mixed') {
        if (!prevMix || first) {
          // A blank split: the user adds each use. The shell's defaults come from
          // the type already chosen (or the first type) until the first use is added.
          S.mix = {uses: [], active: -1, open: true};
          if (!D.archetypes.types[S.type]) S.type = Object.keys(D.archetypes.types)[0];
          if (first) S.sc = null;
          resetScenario();
        } else if (S.mix.uses.length) { syncActive(); setActiveType(S.mix.uses[S.mix.active].type); }
      } else {
        S.mix = null; S.type = s.type;
        if (first) S.sc = null;
        resetScenario();
      }
      if (changed === 'station' && S.mix) {       // envelope defaults follow the new climate zone
        var keepProg = progOf(S.sc); resetScenario(); Object.keys(keepProg).forEach(function (k) { S.sc[k] = keepProg[k]; });
      }
      S.ep = null; S.mixEp = {};
    }
    S.sc.gfa_m2 = gfa; S.sc.n_floors = nf; S.sc.station = S.station;
    if (S.mix && S.mix.uses.length) S.sc.type = S.mix.uses[S.mix.active].type;
    S.setupDone = true; S.custom = {}; S.rebuild = true;
  }
  function setupBarHtml() {
    var s = S.setup, done = setupValid(s), n = 0;
    if (s.station) n++; if (parseFloat(s.gfa) > 0) n++; if (parseInt(s.floors, 10) >= 1) n++; if (s.type) n++;
    var h = '<section class="setup" aria-label="Project setup">' + (S.setupDone ? '' :
      '<p class="setup-intro"><b>Start with four entries.</b> Asked each time the tool opens; everything below fills in from them. ' +
      'Or open a saved project from the Project menu.</p>') + '<div class="setup-row">';
    h += '<label class="sf sf-loc"><span>Location *</span>' + locationField('s-station', s.station, s.locText) + '</label>';
    h += '<label class="sf sf-gfa"><span>Floor area *</span><span class="in"><input id="s-gfa" type="number" min="0" inputmode="decimal" placeholder="e.g. ' +
      (isIP() ? '100,000' : '10,000') + '" value="' + esc(s.gfa) + '"><span class="sfx">' + (isIP() ? 'ft²' : 'm²') + '</span></span></label>';
    h += '<label class="sf sf-n"><span>Floors *</span><input id="s-floors" type="number" min="1" max="60" step="1" inputmode="numeric" placeholder="e.g. 4" value="' + esc(s.floors) + '"></label>';
    h += '<label class="sf sf-type"><span>Building type *</span><select id="s-type"><option value="">Choose a type</option>' +
      Object.keys(D.archetypes.types).map(function (k) { return '<option value="' + k + '"' + (k === s.type ? ' selected' : '') + '>' + esc(typeLabel(k)) + '</option>'; }).join('') +
      '<option value="mixed"' + (s.type === 'mixed' ? ' selected' : '') + '>Mixed use: split between several types</option></select></label>';
    var st = !(done && S.setupDone) ? n + ' of 4 done' : mixEmpty() ? 'Add the uses below' : '✓ Ready';
    h += '<span class="setup-st' + (done && S.setupDone && !mixEmpty() ? ' ok' : '') + '">' + st + '</span>';
    return h + '</div></section>';
  }
  function useIntensity(p) {      // whole building as this use: governing peaks per 1,000 ft² (or per 100 m²)
    var g = p.res.source === 'none' ? null : governed(p.res, p.sc);
    if (!g) return null;
    var per = isIP() ? p.sc.gfa_m2 * C.FT2_PER_M2 / 1000 : p.sc.gfa_m2 / 100;
    return {c: capC(g.clg) / per, h: capH(g.htg) / per};
  }
  function splitPanelHtml() {
    if (!S.mix || !S.setupDone) return '';
    var m = S.mix, gfa = S.sc.gfa_m2;
    var strip = '<div class="split-strip" aria-hidden="true">' + m.uses.map(function (u, i) {
      return '<span data-seg-i="' + i + '" style="flex:' + Math.max(u.share, 0.001) + ' 1 0;background:' + USE_COLORS[i % USE_COLORS.length] + '"></span>';
    }).join('') + '</div>';
    var summary = m.uses.map(function (u) { return shortLabel(u.type) + ' ' + fmt(u.share, 1) + '%'; }).join(' · ');
    if (!m.open && m.uses.length) return '<section class="split closed" aria-label="Program split"><b>Program split</b>' + strip +
      '<span class="split-sum">' + esc(summary) + '</span><button type="button" class="btn secondary" id="b-split" aria-expanded="false">Edit split ▾</button></section>';
    var unused = Object.keys(D.archetypes.types).filter(function (k) { return !m.uses.some(function (u) { return u.type === k; }); });
    var h = '<section class="split' + (m.uses.length ? '' : ' empty') + '" aria-label="Program split"><div class="split-main"><div class="split-head"><h2>Program split</h2>' +
      '<span class="sub">Share of floor area. Moving one slider rescales the others to 100%.</span><span class="ws-sp"></span>' +
      (m.uses.length ? '<button type="button" class="btn text" id="b-split" aria-expanded="true">Hide ▴</button>' : '') + '</div>' +
      (m.uses.length ? strip : '<p class="split-empty">No uses yet. Add each use in this building below; the first takes 100% of the floor area and each one you add takes an equal share, which you can then adjust.</p>');
    m.uses.forEach(function (u, i) {
      h += '<div class="split-row"><i class="dot" style="background:' + USE_COLORS[i % USE_COLORS.length] + '"></i>' +
        '<label for="s-share-' + i + '">' + esc(typeLabel(u.type)) + '</label>' +
        '<input type="range" id="s-share-' + i + '" data-share="' + i + '" min="0" max="100" step="0.5" value="' + u.share.toFixed(1) + '"' + (m.uses.length === 1 ? ' disabled' : '') + '>' +
        '<span class="in pct"><input type="number" data-sharen="' + i + '" min="0" max="100" step="0.5" aria-label="Share of ' + esc(typeLabel(u.type)) + ', percent" value="' + u.share.toFixed(1) + '"' + (m.uses.length === 1 ? ' disabled' : '') + '><span class="sfx">%</span></span>' +
        '<span class="split-area" data-area-i="' + i + '">' + area(gfa * u.share / 100) + '</span>' +
        '<button type="button" class="btn text split-del" data-use-del="' + i + '" aria-label="Remove ' + esc(typeLabel(u.type)) + '" title="Remove this use">×</button></div>';
    });
    h += (m.uses.length === 1 ? '<p class="sub split-one">One use takes the whole building. Add another to split the floor area.</p>' : '') +
      '<div class="split-foot">' + (unused.length ? '<label>Add a use <select id="s-add-use"><option value="">Choose…</option>' +
      unused.map(function (k) { return '<option value="' + k + '">' + esc(typeLabel(k)) + '</option>'; }).join('') + '</select></label>' : '') +
      '<span class="sub">Each use is simulated as the whole building and blended by share, as if it were spread over every floor.</span></div></div>';
    if (!m.uses.length) return h + '</section>';
    var rows = useResults().map(function (p) { var x = useIntensity(p); return '<tr><td>' + esc(shortLabel(p.u.type)) + '</td><td class="num">' +
      (x ? fmt(x.c, 2) + ' ' + uC() : '–') + '</td><td class="num">' + (x ? fmt(x.h, isIP() ? 1 : 2) + ' ' + uH() : '–') + '</td></tr>'; }).join('');
    h += '<aside class="split-side"><h3>What each use adds</h3><table class="t"><thead><tr><th>Per ' + (isIP() ? '1,000 ft²' : '100 m²') +
      ' of…</th><th class="num">Cooling</th><th class="num">Heating</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<p class="sub">Each use as the whole building. Moving area to a use with a higher figure raises the peak.</p></aside>';
    return h + '</section>';
  }
  // While a slider is dragged: update the numbers in place (re-rendering would drop the drag).
  function updateSplitDom() {
    S.mix.uses.forEach(function (u, i) {
      var r = document.getElementById('s-share-' + i), nb = document.querySelector('[data-sharen="' + i + '"]');
      var ar = document.querySelector('[data-area-i="' + i + '"]'), sg = document.querySelector('[data-seg-i="' + i + '"]');
      if (r && document.activeElement !== r) r.value = u.share.toFixed(1);
      if (nb && document.activeElement !== nb) nb.value = u.share.toFixed(1);
      if (ar) ar.textContent = area(S.sc.gfa_m2 * u.share / 100);
      if (sg) sg.style.flex = Math.max(u.share, 0.001) + ' 1 0';
    });
  }
  // Redraw the setup bar and split panel, unless nothing changed. Replacing a
  // focused field fires its change event, which re-enters here: skip that.
  function refreshTop() {
    var el = document.getElementById('ws-top');
    if (!el || S.inTop) return;
    var html = setupBarHtml() + splitPanelHtml();
    if (html === S.topHtml && el.innerHTML) return;
    S.inTop = true;
    try { el.innerHTML = html; S.topHtml = html; } finally { S.inTop = false; }
  }

  // Everything the page remembers between visits. The same object is the
  // content of a project file (Project menu).
  function snapshot() {
    return {type: S.type, station: S.station, czOverride: S.czOverride,
      coolPct: S.coolPct, heatPct: S.heatPct, sc: S.sc, baseline: S.baseline, tab: S.tab, bdMode: S.bdMode, units: S.units,
      showSources: S.showSources, plant: S.plant, rates: S.rates, energy: S.energy, annual: S.annual, compare: S.compare, sys: S.sys, hiddenMeasures: S.hiddenMeasures, infFacade: S.infFacade,
      campus: {station: S.campus.station, list: S.campus.list, ep: S.campus.ep},
      mix: S.mix ? (syncActive(), {uses: S.mix.uses, active: S.mix.active, open: S.mix.open}) : null, adv: S.adv};
  }

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(snapshot()));
    } catch (e) { /* storage unavailable: state just isn't remembered */ }
  }

  function applyState(s) {
    if (!s || !D.archetypes.types[s.type] || !s.sc || envZones().indexOf(s.sc.climate_zone) < 0) return false;
    S.type = s.type; S.station = okStationId(s.station) ? s.station : D.stations[0].id; S.czOverride = envZones().indexOf(s.czOverride) >= 0 ? s.czOverride : null;
    S.coolPct = ['0.4', '1', '2'].indexOf(s.coolPct) >= 0 ? s.coolPct : '0.4';
    S.heatPct = ['99.6', '99'].indexOf(s.heatPct) >= 0 ? s.heatPct : '99.6';
    S.units = s.units === 'si' ? 'si' : 'ip';
    S.tab = s.tab === 'details' ? 'details' : 'summary'; S.bdMode = s.bdMode === 'pct' ? 'pct' : 'abs';
    S.showSources = false;
    if (s.plant) S.plant = s.plant;
    if (s.rates) S.rates = {cooling: s.rates.cooling || {}, heating: s.rates.heating || {}};
    if (s.energy) Object.keys(S.energy).forEach(function (k) { if (s.energy[k] !== undefined) S.energy[k] = s.energy[k]; });
    S.annual = s.annual || null;
    var d = C.defaults(D, S.type, s.sc.climate_zone);
    S.prov = d.provenance; S.verify = d.verify; S.defaults = d.scenario;
    S.sc = s.sc; S.baseline = s.baseline || null;
    S.compare = Array.isArray(s.compare) ? s.compare.slice(0, CMP_MAX) : [];
    S.hiddenMeasures = s.hiddenMeasures && typeof s.hiddenMeasures === 'object' ? s.hiddenMeasures : {};
    S.infFacade = typeof s.infFacade === 'number' ? s.infFacade : null;
    if (s.sys) ['vavMin', 'lossC', 'lossH'].forEach(function (k) { if (s.sys[k] != null) S.sys[k] = s.sys[k]; });
    if (s.campus) { S.campus.station = s.campus.station || null; S.campus.list = s.campus.list || []; S.campus.ep = s.campus.ep || {}; }
    S.adv = !!s.adv;
    S.mix = null; S.mixEp = {};
    var mx = s.mix;
    if (mx && Array.isArray(mx.uses) && mx.uses.length >= 1 && mx.uses.every(function (u) { return u && D.archetypes.types[u.type] && okNum(u.share) && u.prog; })) {
      var act = mx.active >= 0 && mx.active < mx.uses.length ? mx.active : 0;
      S.mix = {uses: mx.uses.map(function (u) { return {type: u.type, share: u.share, prog: u.prog}; }), active: act, open: mx.open !== false};
      if (S.mix.uses[act].type !== S.type) { S.mix = null; }        // inconsistent: drop the split
    }
    return true;
  }

  function restore() {
    try { return applyState(JSON.parse(localStorage.getItem(STORE_KEY) || 'null')); } catch (e) { return false; }
  }

  // ── Project file ───────────────────────────────────────────────────────
  // A project file holds the inputs and settings (the snapshot above), not
  // simulation results: instant estimates come back at once, and EnergyPlus
  // runs are repeated with one click. A file may come from anywhere, so every
  // value is checked against what the page itself can produce before use.
  var PROJECT_FORMAT = 'peak-load-tool.project', PROJECT_VERSION = 1;

  function projectText() {
    var st = JSON.parse(JSON.stringify(snapshot()));
    st.annual = null; st.campus.ep = {};
    if (st.baseline) st.baseline.ep = null;
    st.compare.forEach(function (o) { o.ep = null; });
    return JSON.stringify({format: PROJECT_FORMAT, version: PROJECT_VERSION, saved: new Date().toISOString(),
      note: 'Peak Load Tool project: inputs and settings. Open it in the tool with Project, then Open a project file.', state: st}, null, 1);
  }

  function projectName() {
    var t = (D.archetypes.types[S.type].label + ' ' + stationById(S.station).label).toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return 'peak-load-' + t + '-' + new Date().toISOString().slice(0, 10) + '.peakload.json';
  }

  function okNum(v) { return typeof v === 'number' && isFinite(v); }
  function numText(v) {                    // an input box's value: a number, or '' when blank
    if (okNum(v)) return v;
    return typeof v === 'string' && v.trim() !== '' && isFinite(+v) ? v.trim() : '';
  }
  function okStation(id) { return okStationId(id); }

  // A scenario from a file: only the fields and value types the page uses;
  // anything missing takes the building type's default.
  function cleanScenario(sc, type, station) {
    if (!sc || typeof sc !== 'object' || Array.isArray(sc) || envZones().indexOf(sc.climate_zone) < 0) return null;
    var d = C.defaults(D, type, sc.climate_zone).scenario, out = {};
    Object.keys(sc).forEach(function (k) {
      if (k === 'type' || k === 'climate_zone' || k === 'station') return;
      var v = sc[k], t = typeof d[k];
      if (okNum(v) ? (t === 'number' || t === 'object' || t === 'undefined')
        : typeof v === 'boolean' ? (t === 'boolean' || t === 'undefined')
        : v === null && t === 'object') out[k] = v;
    });
    Object.keys(d).forEach(function (k) { if (!(k in out)) out[k] = d[k]; });
    out.type = type; out.climate_zone = sc.climate_zone; out.station = station;
    return out;
  }

  function cleanProject(f) {
    if (!f || f.format !== PROJECT_FORMAT || !f.state || typeof f.state !== 'object') throw new Error('This is not a Peak Load Tool project file.');
    if (!(f.version <= PROJECT_VERSION)) throw new Error('This project was saved by a newer version of the tool. Open it there, or update this page.');
    var s = f.state, type = s.type;
    if (!D.archetypes.types[type]) throw new Error('The building type in this project is not in this version of the tool.');
    if (!okStation(s.station)) throw new Error('The location in this project is not in this version of the tool.');
    var sc = cleanScenario(s.sc, type, s.station);
    if (!sc) throw new Error('The building inputs in this project could not be read.');
    var plant = {}, rates = {cooling: {}, heating: {}};
    ['cooling', 'heating'].forEach(function (k) {
      plant[k] = s.plant && PLANTS[k].indexOf(s.plant[k]) >= 0 ? s.plant[k] : PLANTS[k][0];
      var r = s.rates && s.rates[k];
      if (r && typeof r === 'object') PLANTS[k].forEach(function (p) { var v = numText(r[p]); if (v !== '') rates[k][p] = v; });
    });
    var energy = {};
    Object.keys(S.energy).forEach(function (k) {
      var v = s.energy && s.energy[k];
      energy[k] = k === 'heatSource' ? (['gas', 'electric', 'heatpump'].indexOf(v) >= 0 ? v : 'gas') : numText(v);
    });
    var sys = {};
    ['vavMin', 'lossC', 'lossH'].forEach(function (k) { sys[k] = numText(s.sys && s.sys[k]); });
    var hidden = {};
    if (s.hiddenMeasures && typeof s.hiddenMeasures === 'object') Object.keys(s.hiddenMeasures).forEach(function (k) {
      if (s.hiddenMeasures[k] === true && /^[\w.|-]{1,80}$/.test(k)) hidden[k] = true;
    });
    var compare = (Array.isArray(s.compare) ? s.compare : []).slice(0, CMP_MAX).map(function (o, i) {
      if (!o || !D.archetypes.types[o.type] || !okStation(o.station)) return null;
      var osc = cleanScenario(o.sc, o.type, o.station);
      return osc && {name: String(o.name || 'Option ' + (i + 1)).slice(0, 40), type: o.type, station: o.station,
        czOverride: envZones().indexOf(o.czOverride) >= 0 ? o.czOverride : null, sc: osc, ep: null};
    }).filter(Boolean);
    var bsc = s.baseline && cleanScenario(s.baseline.sc, type, s.station);
    var cst = s.campus && okStation(s.campus.station) ? s.campus.station : null;
    var list = (s.campus && Array.isArray(s.campus.list) ? s.campus.list : []).slice(0, 100).map(function (b, i) {
      if (!b || !D.archetypes.types[b.type] || !(okNum(b.gfa_m2) && b.gfa_m2 > 0) || !(okNum(b.n_floors) && b.n_floors >= 1)) return null;
      return {name: String(b.name || 'Building ' + (i + 1)).slice(0, 60), type: b.type, gfa_m2: b.gfa_m2, n_floors: Math.round(b.n_floors),
        sc: b.sc && cst ? cleanScenario(b.sc, b.type, cst) : null};
    }).filter(Boolean);
    var mixc = null;
    if (s.mix && Array.isArray(s.mix.uses) && s.mix.uses.length >= 1 && s.mix.uses.length <= 9) {
      var seenT = {}, uses = s.mix.uses.map(function (u) {
        if (!u || !D.archetypes.types[u.type] || seenT[u.type] || !(okNum(u.share) && u.share >= 0 && u.share <= 100)) return null;
        seenT[u.type] = true;
        var full = cleanScenario(Object.assign({climate_zone: sc.climate_zone}, u.prog || {}), u.type, s.station);
        return full && {type: u.type, share: u.share, prog: progOf(full)};
      });
      var tot = uses.reduce(function (t, u) { return t + (u ? u.share : 0); }, 0);
      if (uses.every(Boolean) && tot > 0) {
        uses.forEach(function (u) { u.share = u.share * 100 / tot; });
        var act = s.mix.active >= 0 && s.mix.active < uses.length ? s.mix.active : 0;
        if (uses[act].type === type) mixc = {uses: uses, active: act, open: s.mix.open !== false};
      }
    }
    return {mix: mixc, adv: s.adv === true, type: type, station: s.station, czOverride: s.czOverride, coolPct: s.coolPct, heatPct: s.heatPct, sc: sc,
      baseline: bsc ? {sc: bsc, ep: null} : null, tab: s.tab, bdMode: s.bdMode, units: s.units, plant: plant, rates: rates,
      energy: energy, annual: null, compare: compare, sys: sys, hiddenMeasures: hidden,
      infFacade: okNum(s.infFacade) && s.infFacade >= 0 ? s.infFacade : null, campus: {station: cst, list: list, ep: {}}};
  }

  function openProject(file) {
    if (!file) return;
    if (file.size > 5e6) { projectMsg('That file is too large to be a project file.', true); return; }
    var rd = new FileReader();
    rd.onerror = function () { projectMsg('The file could not be read.', true); };
    rd.onload = function () {
      var st;
      try { st = cleanProject(JSON.parse(rd.result)); } catch (e) {
        projectMsg(e instanceof SyntaxError ? 'This is not a Peak Load Tool project file.' : e.message, true); return;
      }
      // Clear everything tied to the previous project before loading.
      S.ep = null; S.epSens = null; S.epSensRunning = null; S.epSensError = null; S.epMix = null; S.epMixRunning = null; S.epMixError = null; S.runError = null; S.annualError = null;
      S.custom = {}; S.rebuild = true; S.opt.result = null; S.campus.error = null;
      applyState(st);
      setupFromState(); S.setupDone = true;
      save();
      projectMsg('Opened ' + file.name.slice(0, 80) + '. Inputs and settings are restored. EnergyPlus results are not kept in project files: run them again if you need them.', false);
      if (location.hash === '#workspace') route(); else location.hash = '#workspace';
    };
    rd.readAsText(file);
  }

  // Short confirmation or error after saving or opening a project.
  function projectMsg(text, isError) {
    var el = document.getElementById('project-msg');
    if (!el) return;
    el.textContent = text; el.className = 'project-msg' + (isError ? ' err' : ''); el.hidden = false;
    clearTimeout(projectMsg.t);
    projectMsg.t = setTimeout(function () { el.hidden = true; }, isError ? 12000 : 8000);
  }

  // "Project" menu: save this project to a file, or open one saved earlier.
  function projectButtons() {
    return '<details class="proj-menu"><summary class="btn text">Project</summary><div class="proj-pop">' +
      '<button type="button" class="proj-item" data-proj="save">Save project to a file</button>' +
      '<label class="proj-item">Open a project file…' +
      '<input type="file" data-proj="open" accept=".json,.peakload.json,application/json" class="sr-only"></label>' +
      '<p class="proj-hint">Saves inputs, settings, compared options and campus buildings. EnergyPlus results are not saved.</p></div></details>';
  }


  // ── Helpers ─────────────────────────────────────────────────────────────
  function fmt(v, d) {
    if (v === null || v === undefined || isNaN(v)) return '–';
    return (+v).toLocaleString('en-US', {minimumFractionDigits: d, maximumFractionDigits: d});
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
    });
  }
  function scenarioHash(sc) {
    var o = {};
    Object.keys(sc).sort().forEach(function (k) { o[k] = sc[k]; });
    return JSON.stringify(o);
  }
  function engineInput(sc) {
    var out = {};
    Object.keys(D.fields).forEach(function (k) { if (sc[k] !== undefined) out[k] = sc[k]; });
    out.station = S.station; out.type = sc.type || S.type;
    return out;
  }
  function tons(w) { return w / 1000 / C.KW_PER_TON; }
  function mbh(w) { return w / 1000 * C.MBH_PER_KW; }
  function seg(name, options, current) {
    return '<div class="seg" data-seg="' + name + '">' + options.map(function (o) {
      return '<button type="button" data-v="' + esc(o[0]) + '" aria-pressed="' + (current === o[0]) + '"' + (current === o[0] ? ' class="on"' : '') + '>' + esc(o[1]) + '</button>';
    }).join('') + '</div>';
  }

  // Result for a scenario: a matching EnergyPlus run wins, else the surrogate.
  function resultFor(sc, epRun) {
    if (epRun && epRun.hash === scenarioHash(sc)) return C.energyplusResult(epRun.run);
    var key = modelKeyFor(sc.type, sc.station), m = key && SUR[key];
    if (!m && key && SUR_INDEX[key]) {
      loadModel(key);
      return {source: 'none', reason: SUR_LOADING[key] === 'error' ? 'load-error' : 'loading'};
    }
    if (!m) return {source: 'none', reason: 'no-model'};
    // A model that missed the accuracy limit on its independent EnergyPlus test
    // is still shown, labelled as indicative with its tested error, next to a
    // one-click EnergyPlus confirmation.
    var failed = C.failedTest(m, sc.type, ms(sc));
    var r = C.surrogateResult(m, ms(sc));
    if (r.incompatible) return {source: 'none', reason: 'incompatible'};
    if (r.fixedDiffs.length) return {source: 'none', reason: 'fixed', fixedDiffs: r.fixedDiffs};
    if (failed) r.failed = failed;
    var sl = standinOf(sc.station);
    if (sl) r.standin = {id: sl.standin, label: stationById(sl.standin).label, diffs: sl.diffs, zone: sl.zone,
      mirrored: needsMirror(sc.station)};
    return r;
  }

  function governed(result, sc) {
    if (!result || !result.dd) return null;
    var g = C.governing(result, S.coolPct, S.heatPct);
    var cf = sc.cooling_sizing_factor, hf = sc.heating_sizing_factor;
    var c = g.cooling, h = g.heating;
    return {
      source: result.source, failed: result.failed || null, standin: result.standin || null, gfa: sc.gfa_m2, result: result, cBlock: c, hBlock: h,
      cKey: c && c.key, hKey: h && h.key,
      clg: c && c.total_w * cf, clgSens: c && c.sensible_w != null ? c.sensible_w * cf : null,
      clgLat: c && c.latent_w != null ? c.latent_w * cf : null,
      clgOA: c && c.outdoor_air_w != null ? c.outdoor_air_w : null, clgRaw: c && c.total_w,
      clgHR: c && c.heat_recovery_w != null ? c.heat_recovery_w : null,
      clgSop: c && c.sum_of_zone_peaks_w != null ? c.sum_of_zone_peaks_w * cf : null,
      supply: c && c.supply_air_m3s, time: c && c.time, oat: c && c.outdoor_db_c, errC: c && c.err_pct,
      htg: h && h.total_w * hf, htgRaw: h && h.total_w,
      htgSop: h && h.sum_of_zone_peaks_w != null ? h.sum_of_zone_peaks_w * hf : null,
      hTime: h && h.time, errH: h && h.err_pct, cf: cf, hf: hf,
      clgTs: c && c.max_timestep_w, clgTsTime: c && c.max_timestep_time,
      htgTs: h && h.max_timestep_w, htgTsTime: h && h.max_timestep_time
    };
  }

  // ── Rendering: inputs ───────────────────────────────────────────────────
  function isChanged(key, unit) {
    var v = S.sc[key], def = S.defaults[key];
    if (unit === 'bool') return !!v !== !!def;
    return !(v === def || (v != null && def != null && Math.abs(v - def) < 1e-9));
  }

  // Under each input: "Changed (default X)", else the default's source when
  // sources are switched on.
  function srcHint(key, unit) {
    var def = S.defaults[key], src = S.prov[key] || '';
    if (isChanged(key, unit)) {
      return '<span class="changed">Changed (default ' +
        (unit === 'bool' ? (def ? 'on' : 'off') : esc(def === null ? 'none' : toDisp(unit, def))) + ')</span>';
    }
    return S.showSources ? esc(src) : '';
  }

  function unitOf(key) {
    var unit = null;
    GROUPS.forEach(function (g) { g.fields.forEach(function (f) { if (f[0] === key) unit = f[2]; }); });
    return unit;
  }

  function fieldHtml(key, label, unit, step) {
    var v = S.sc[key], spec = D.fields[key] || {};
    var vb = S.verify[key] ? '<span class="verify" title="Default not yet checked against its cited source">verify</span>' : '';
    var hint = '<span class="hint" data-src="' + key + '">' + srcHint(key, unit) + '</span>';
    var ip = otherUnits(unit, v), dv = toDisp(unit, v);
    if (unit === 'bool') {
      return '<div class="field"><label for="f-' + key + '">' + esc(label) + vb + '</label>' +
        '<input id="f-' + key + '" type="checkbox" data-k="' + key + '"' + (v ? ' checked' : '') + ' style="width:auto;justify-self:end">' +
        hint + '</div>';
    }
    var ul = unitLabel(unit), u = ul ? ' (' + ul + ')' : '';
    var mn = spec.min !== undefined ? toDisp(unit, spec.min) : undefined, mx = spec.max !== undefined ? toDisp(unit, spec.max) : undefined;
    // Browsers count spinner steps from min: put min on the step grid so the
    // arrows land on round values (the true limits are checked on entry).
    var st = dispStep(unit, step);
    if (mn !== undefined && st > 0) { mn = +(Math.floor(mn / st + 1e-9) * st).toFixed(6); mx = +(Math.ceil(mx / st - 1e-9) * st).toFixed(6); }
    return '<div class="field"><label for="f-' + key + '">' + esc(label) + '<span class="unit">' + esc(u) + '</span>' + vb + '</label>' +
      '<input id="f-' + key + '" type="number" inputmode="decimal" data-k="' + key + '" step="' + st + '"' +
      (mn !== undefined ? ' min="' + mn + '" max="' + mx + '"' : '') +
      ' value="' + (dv === null || dv === undefined ? '' : dv) + '">' +
      (ip ? '<span class="ip" data-ip="' + key + '">' + ip + '</span>' : '<span class="ip" data-ip="' + key + '"></span>') + hint + '</div>';
  }

  // Which fields each group shows. Ventilation shows the method the building
  // type uses (62.1 rates or air changes); the other method sits in Advanced.
  function groupFields(g) {
    var byAch = (S.defaults.oa_ach || 0) > 0 && !(S.defaults.oa_per_person_ls > 0) && !(S.defaults.oa_per_area_ls_m2 > 0);
    var other = byAch ? VENT_6201 : ['oa_ach'];
    if (g.title === 'Ventilation and air leakage') return g.fields.filter(function (f) { return other.indexOf(f[0]) < 0; });
    if (g.title === 'Advanced') {
      var vent = GROUPS[3].fields.filter(function (f) { return other.indexOf(f[0]) >= 0; });
      return vent.concat(g.fields);
    }
    return g.fields;
  }

  // Inputs changed outside the Inputs view's own boxes (type, station,
  // units, reset, applied plans): rebuild that view on its next render.
  function renderInputs() { S.rebuild = true; }

  function czFieldHtml() {
    return '<div class="field"><label for="f-cz">Code climate zone (envelope defaults)</label><select id="f-cz">' +
      '<option value="">From weather file (' + esc(stationZone()) + ')</option>' +
      envZones().map(function (z) {
        return '<option value="' + z + '"' + (z === S.czOverride ? ' selected' : '') + '>' + z + '</option>';
      }).join('') + '</select><span class="hint">Only if the project\'s county zone (ASHRAE 169) differs from the ' +
      'zone computed from the weather data (' + esc(stationById(S.station).climate_zone_stat) + '). Changing it resets the envelope defaults.</span></div>';
  }
  function energyHtml() {
    var E = S.energy, heatEffLabel = E.heatSource === 'gas' ? 'Boiler efficiency (fraction, e.g. 0.9)' :
      (E.heatSource === 'heatpump' ? 'Heat pump heating COP' : '');
    return '<p class="sub">Used to turn the annual run\'s heating and cooling into electricity and gas, and those into carbon. ' +
      'Your values: the tool has no built-in efficiencies or emission factors.</p>' +
      energyField('cop', 'Cooling plant COP (kW cooling per kW electric)', 0.1) +
      '<div class="field"><label for="f-e-heatSource">Heating source</label><select id="f-e-heatSource">' +
      [['gas', 'Gas boiler'], ['electric', 'Electric resistance'], ['heatpump', 'Heat pump']].map(function (o) {
        return '<option value="' + o[0] + '"' + (E.heatSource === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
      }).join('') + '</select></div>' +
      (heatEffLabel ? energyField('heatEff', heatEffLabel, 0.01) : '') +
      energyField('sfp', 'Fan power (' + (isIP() ? 'W per cfm' : 'W per L/s') + ' of supply air)', dispStep('W/(L/s)', 0.1), 'W/(L/s)') +
      energyField('efElec', 'Electricity carbon factor (kg CO₂e per kWh)', 0.001) +
      (E.heatSource === 'gas' ? energyField('efGas', 'Gas carbon factor (kg CO₂e per therm)', 0.01) : '');
  }
  function plantHtml() {
    var h = '<p class="sub">Your installed-cost rates per plant type. The tool has no built-in cost data.</p>';
    ['cooling', 'heating'].forEach(function (kind) {
      var unit = isIP() ? (kind === 'cooling' ? '$ per ton' : '$ per MBH') : '$ per kW', cur = S.plant[kind];
      h += '<div class="field wide"><label for="f-plant-' + kind + '">' + (kind === 'cooling' ? 'Cooling plant' : 'Heating plant') + '</label>' +
        '<select id="f-plant-' + kind + '">' + PLANTS[kind].map(function (p) {
          return '<option' + (p === cur ? ' selected' : '') + '>' + esc(p) + '</option>';
        }).join('') + '</select></div>' +
        '<div class="field"><label for="f-rate-' + kind + '">' + esc(cur) + ' (' + unit + ')</label>' +
        '<input id="f-rate-' + kind + '" type="number" min="0" step="10" value="' + esc(rateToDisp(kind, S.rates[kind][cur] || '')) + '"></div>';
    });
    return h;
  }

  function energyField(k, label, step, unit) {
    var v = S.energy[k], dv = unit && v !== '' && !isNaN(parseFloat(v)) ? toDisp(unit, parseFloat(v)) : v;
    return '<div class="field"><label for="f-e-' + k + '">' + esc(label) + '</label><input id="f-e-' + k +
      '" type="number" min="0" step="' + step + '" value="' + esc(dv) + '"></div>';
  }

  // ── Rendering: shared pieces ────────────────────────────────────────────
  function unitsToggle() {
    return '<div class="units-toggle" role="group" aria-label="Units">' +
      '<button type="button" data-units="ip" aria-pressed="' + isIP() + '"' + (isIP() ? ' class="on"' : '') + '>Imperial</button>' +
      '<button type="button" data-units="si" aria-pressed="' + !isIP() + '"' + (!isIP() ? ' class="on"' : '') + '>Metric</button></div>';
  }
  function renderStatus() { document.getElementById('status').innerHTML = projectButtons() + unitsToggle(); }

  function sourceBadge(g) {
    if (!g) return '<span class="badge none">No result</span>';
    if (g.source === 'energyplus') return '<span class="badge ep">EnergyPlus run</span>';
    return '<span class="badge sur">' + (g.failed ? srcText(g) : 'Surrogate estimate') + '</span>';
  }

  // Short source label: EnergyPlus, an instant estimate, or (model above the
  // accuracy limit on its test) an indicative estimate with that tested error.
  function srcText(g) {
    if (!g) return 'Needs EnergyPlus';
    if (g.source === 'energyplus') return 'EnergyPlus';
    return (g.failed ? 'Indicative estimate · ±' + fmt(Math.ceil(g.failed.worst), 0) + '%' : 'Instant estimate') + (g.standin ? ' · stand-in' : '');
  }

  function deltaHtml(cur, base, unitFmt) {
    if (base == null || cur == null || !base) return '';
    var d = cur - base, pct = d / base * 100;
    var cls = d < 0 ? 'down' : (d > 0 ? 'up' : '');
    return '<div class="delta ' + cls + '">' + (d > 0 ? '+' : '') + unitFmt(d) + ' (' + (pct > 0 ? '+' : '') + fmt(pct, 1) + '%) vs baseline</div>';
  }

  function headlineKpis(g, b) {
    var ft2 = g.gfa * C.FT2_PER_M2, t = tons(g.clg), m = mbh(g.htg);
    var h = '<div class="kpis two">';
    var cC = capC(g.clg), cH = capH(g.htg);
    h += '<div class="kpi cool"><div class="kpi-label">Peak cooling (block)</div><div class="kpi-value">' + fmt(cC, isIP() ? 1 : 0) + '<span class="kpi-unit">' + uC() + '</span></div>' +
      '<div class="kpi-sec">' + (isIP() ? fmt(ft2 / t, 0) + ' ft²/ton · ' + fmt(g.clg / 1000, 0) + ' kW' : fmt(g.clg / g.gfa, 1) + ' W/m² · ' + fmt(t, 1) + ' tons') + '</div>' +
      deltaHtml(cC, b && capC(b.clg), function (v) { return fmt(v, isIP() ? 1 : 0) + ' ' + uC(); }) + '</div>';
    h += '<div class="kpi heat"><div class="kpi-label">Peak heating (block)</div><div class="kpi-value">' + fmt(cH, 0) + '<span class="kpi-unit">' + uH() + '</span></div>' +
      '<div class="kpi-sec">' + (isIP() ? fmt(m * 1000 / ft2, 1) + ' Btu/h·ft² · ' + fmt(g.htg / 1000, 0) + ' kW' : fmt(g.htg / g.gfa, 1) + ' W/m² · ' + fmt(m, 0) + ' MBH') + '</div>' +
      deltaHtml(cH, b && capH(b.htg), function (v) { return fmt(v, 0) + ' ' + uH(); }) + '</div>';
    return h + '</div>';
  }

  function noResultHtml(res) {
    var engineOn = S.engine && S.engine.available, h = '<div class="empty">';
    if (res.reason === 'loading') {
      h += 'Loading the trained model…';
    } else if (res.reason === 'load-error') {
      h += 'The trained model file for this building type and station could not be loaded (data/surrogates/). Re-run <code>python engine/fit_surrogate.py</code>.';
    } else if (res.reason === 'failed-test') {
      h += 'No instant estimate here: the trained model for ' + esc(D.archetypes.types[S.type].label) + ' in ' + esc(stationById(S.station).label) +
        ' missed the accuracy limit on its independent test against ' + res.failed.n + ' fresh EnergyPlus runs (worst 95th-percentile error ' +
        fmt(res.failed.worst, 1) + '%, limit ' + fmt(res.failed.limit, 1) + '%).<br>' +
        (engineOn ? 'Click <b>Run full simulation</b> to calculate this scenario.' : esc((S.engine && S.engine.reason) || 'EnergyPlus cannot run in this browser.'));
    } else if (res.reason === 'incompatible') {
      h += 'The trained model for this building type and station was fitted by an older version of the tool.<br>' +
        'Re-run <code>python engine/fit_surrogate.py</code> (no new EnergyPlus runs needed), then reload this page.';
    } else if (res.reason === 'fixed') {
      h += 'The instant estimate was trained with these inputs held fixed, and you have changed them: ' + res.fixedDiffs.map(function (d) {
        if (ADIA_LABEL[d.input]) return '<b>' + esc(ADIA_LABEL[d.input]) + '</b> (not varied in this model\'s training runs)';
        return '<b>' + esc(d.input) + '</b> (trained ' + esc(d.trained === null ? 'none' : d.trained) + ', now ' + esc(d.value === null ? 'none' : d.value) + ')';
      }).join(', ') + '.<br>Click <b>Run full simulation</b> for this scenario.';
    } else if (LOC[S.station] && !LOC[S.station].trained && !LOC[S.station].standin) {
      h += 'No instant estimate for ' + esc(stationById(S.station).label) + ': none of the trained stations is in ASHRAE climate zone ' +
        esc(LOC[S.station].zone.charAt(0)) + ', so no model can stand in.<br>' +
        (engineOn ? 'Click <b>Run full simulation</b>: EnergyPlus runs with this location\'s own ASHRAE design days.' : esc((S.engine && S.engine.reason) || 'EnergyPlus cannot run in this browser.'));
    } else {
      h += 'No trained model for ' + esc(D.archetypes.types[S.type].label) + ' in ' + esc(stationById(S.station).label) + ' yet.<br>' +
        (engineOn ? 'Click <b>Run full simulation</b> to calculate this scenario.' : esc((S.engine && S.engine.reason) || 'EnergyPlus cannot run in this browser.'));
    }
    return h + '</div>';
  }

  // Instant estimates for a location without its own model come from a stand-in.
  function standinNote(id) {
    var l = standinOf(id);
    if (!l) return '';
    var sl = stationById(l.standin), szone = (LOC[l.standin] || {}).zone || sl.climate_zone_stat;
    var parts = (LL.compare || []).map(function (name, i) {
      var d = l.diffs[i];
      return esc(name) + ' ' + (d > 0 ? '+' : d < 0 ? '−' : '±') + (isIP() ? fmt(Math.abs(d) * 1.8, 1) + ' °F' : fmt(Math.abs(d), 1) + ' K');
    });
    return '<div class="note warn standin"><b>Stand-in model.</b> No model was trained for ' + esc(stationById(id).label) +
      ' (ASHRAE zone ' + esc(l.zone) + '), so instant estimates use the one for ' + esc(sl.label) + ' (zone ' + esc(szone) + ')' +
      (szone !== l.zone ? ', the closest trained station in the same thermal zone' : '') + '. Design conditions here differ: ' + parts.join(', ') + '.' +
      (needsMirror(id) ? ' The building is mirrored north–south for the estimate, since this location is in the southern hemisphere.' : '') +
      ' The model\'s tested error applies at ' + esc(sl.label) + ', not here. Click <b>Run full simulation</b> for EnergyPlus with this location\'s own design days; the two are then compared.</div>';
  }

  // EnergyPlus result next to the instant estimate for the same inputs, per design day.
  function crossCheckHtml(res) {
    if (S.mix || !res || res.source !== 'energyplus') return '';
    var est = resultFor(S.sc, null);
    if (!est || est.source !== 'surrogate') return '';
    var sl = standinOf(S.station), who = sl ? 'stand-in model (' + esc(stationById(sl.standin).label) + ')' : 'instant estimate';
    var keys = ['htg_99.6', 'htg_99', 'clg_db_0.4', 'clg_db_1', 'clg_db_2', 'clg_dp_0.4', 'clg_dp_1', 'clg_dp_2'].filter(function (k) {
      return res.dd[k] && est.dd[k] && res.dd[k].total_w != null && est.dd[k].total_w != null;
    });
    if (!keys.length) return '';
    var rows = keys.map(function (k) {
      var e = res.dd[k].total_w, s0 = est.dd[k].total_w, heat = k.indexOf('htg') === 0;
      var cap = heat ? capH : capC, d = e > 0 ? (s0 - e) / e * 100 : null;
      return '<tr><td>' + DD_LABEL[k] + '</td><td class="num">' + fmt(cap(e), 1) + '</td><td class="num">' + fmt(cap(s0), 1) + '</td>' +
        '<td class="num' + (d != null && Math.abs(d) > 5 ? ' bad' : '') + '">' + (d == null ? '–' : (d > 0 ? '+' : '') + fmt(d, 1) + '%') + '</td></tr>';
    }).join('');
    return '<details class="card xcheck"' + (sl ? ' open' : '') + '><summary><b>Cross-check:</b> EnergyPlus vs the ' + who + '</summary>' +
      '<p class="sub">Peak load on each design day, before sizing factors (cooling ' + uC() + ', heating ' + uH() + '). ' +
      'Differences above 5% are marked' + (sl ? '; with a stand-in they mostly reflect the different design conditions, so use the EnergyPlus figures here' : '') + '.</p>' +
      '<div class="scroll-x"><table class="t"><thead><tr><th>Design day</th><th class="num">EnergyPlus</th><th class="num">Estimate</th><th class="num">Estimate vs EnergyPlus</th></tr></thead><tbody>' +
      rows + '</tbody></table></div></details>';
  }

  function surrogateNotes(res, g) {
    var h = '', ho = res.model.holdout;
    if (res.failed) {
      return '<div class="note warn">Indicative estimate. For ' + esc(D.archetypes.types[S.type].label) + ' in ' + esc(stationById(S.station).label) +
        ' the trained model is less accurate than the ' + fmt(res.failed.limit, 0) + '% limit: tested against ' + res.failed.n +
        ' fresh EnergyPlus runs, 95% of its peaks were within ' + fmt(res.failed.worst, 1) + '%. Good for comparing options; click <b>Confirm with EnergyPlus</b> for design numbers.</div>' +
        (res.extrapolated.length ? '<div class="note warn">Outside the trained range: ' + res.extrapolated.map(function (x) {
          return esc(FEATURE_LABELS[x.feature]) + ' ' + fmt(x.value, 2) + ' (trained ' + fmt(x.min, 2) + '–' + fmt(x.max, 2) + ')';
        }).join('; ') + '.</div>' : '');
    }
    h += '<div class="note info">Instant estimate from a model trained on ' + res.model.n + ' EnergyPlus runs' +
      (ho ? ' and tested against ' + ho.n + ' fresh runs: worst 95th-percentile error ' +
        fmt(ho.worst_governing_p95_pct != null ? ho.worst_governing_p95_pct : ho.worst_total_p95_pct, 1) + '% (limit ' + fmt(ho.threshold_pct, 1) + '%)' : '') +
      '. Run EnergyPlus for numbers to put in a basis of design.</div>';
    if (res.extrapolated.length) {
      h += '<div class="note warn">Outside the trained range: ' + res.extrapolated.map(function (x) {
        return esc(FEATURE_LABELS[x.feature]) + ' ' + fmt(x.value, 2) + ' (trained ' + fmt(x.min, 2) + '–' + fmt(x.max, 2) + ')';
      }).join('; ') + '. The estimate is an extrapolation; run EnergyPlus.</div>';
    }
    return h;
  }

  // ── Summary: design-day bar charts ──────────────────────────────────────
  // Vertical bars in SVG. `groups` = [{label, bars:[{name, v, base, strong}]}];
  // values are already in display units.
  function barChart(groups, color, unit, dp, title, width) {
    var W = width || 560, H = 230, left = 46, right = 12, top = 30, bottom = 44;
    var vals = [];
    groups.forEach(function (gr) { gr.bars.forEach(function (b) { vals.push(b.v || 0); if (b.base != null) vals.push(b.base); }); });
    var mx = Math.max.apply(null, vals.concat([1e-9]));
    var step = Math.pow(10, Math.floor(Math.log(mx) / Math.LN10)), nice = [1, 2, 2.5, 5, 10], top0 = mx * 1.12, tick = step;
    for (var i = 0; i < nice.length; i++) { tick = nice[i] * step; if (top0 / tick <= 5) break; }
    var yMax = Math.ceil(top0 / tick) * tick;
    var Y = function (v) { return top + (1 - v / yMax) * (H - top - bottom); };
    var gw = (W - left - right) / groups.length, s = '';
    for (var t = 0; t <= yMax + 1e-9; t += tick) {
      s += '<line x1="' + left + '" x2="' + (W - right) + '" y1="' + Y(t) + '" y2="' + Y(t) + '" class="grid"/>' +
        '<text x="' + (left - 6) + '" y="' + (Y(t) + 3.5) + '" text-anchor="end">' + fmt(t, tick < 1 ? 1 : 0) + '</text>';
    }
    groups.forEach(function (gr, gi) {
      var n = gr.bars.length, bw = Math.min(46, (gw - 24) / n), x0 = left + gi * gw + (gw - bw * n - 6 * (n - 1)) / 2;
      gr.bars.forEach(function (b, bi) {
        var x = x0 + bi * (bw + 6), y = Y(b.v || 0);
        s += '<rect x="' + x + '" y="' + y + '" width="' + bw + '" height="' + (Y(0) - y) + '" rx="3" fill="' + color + '"' +
          (b.strong ? '' : ' fill-opacity="0.35"') + '><title>' + esc(b.name + ': ' + fmt(b.v, dp) + ' ' + unit) + '</title></rect>' +
          '<text x="' + (x + bw / 2) + '" y="' + (y - 5) + '" text-anchor="middle" class="val' + (b.strong ? ' strong' : '') + '">' + fmt(b.v, dp) + '</text>';
        if (b.base != null) {
          s += '<line x1="' + (x - 3) + '" x2="' + (x + bw + 3) + '" y1="' + Y(b.base) + '" y2="' + Y(b.base) + '" class="base"/>';
        }
        s += '<text x="' + (x + bw / 2) + '" y="' + (H - bottom + 14) + '" text-anchor="middle">' + esc(b.short || '') + '</text>';
      });
      s += '<text x="' + (left + gi * gw + gw / 2) + '" y="' + (H - bottom + 30) + '" text-anchor="middle" class="grp-label">' + esc(gr.label) + '</text>';
    });
    s += '<line x1="' + left + '" x2="' + (W - right) + '" y1="' + Y(0) + '" y2="' + Y(0) + '" class="axis"/>';
    return '<div class="chart bars"><svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(title) + '">' +
      '<text x="' + left + '" y="16" class="title">' + esc(title) + ' (' + esc(unit) + ')</text>' + s + '</svg></div>';
  }

  function designDayCard(g, b) {
    var dd = g.result.dd, bdd = b ? b.result.dd : null, cf = g.cf, hf = g.hf;
    var cg = [];
    ['0.4', '1', '2'].forEach(function (p) {
      var a = dd['clg_db_' + p], d = dd['clg_dp_' + p], gov = a && d ? (d.total_w > a.total_w ? 'dp' : 'db') : (a ? 'db' : 'dp');
      var bars = [];
      [['db', a, 'DB'], ['dp', d, 'DP']].forEach(function (x) {
        if (!x[1]) return;
        var bb = bdd && bdd['clg_' + x[0] + '_' + p];
        bars.push({name: (x[0] === 'db' ? 'Dry-bulb day ' : 'Dew-point day ') + p + '%', short: x[2], v: capC(x[1].total_w * cf),
          base: bb ? capC(bb.total_w * b.cf) : null, strong: x[0] === gov && p === S.coolPct});
      });
      cg.push({label: p + '%' + (p === S.coolPct ? ' (selected)' : ''), bars: bars});
    });
    var hg = ['99.6', '99'].map(function (p) {
      var r = dd['htg_' + p], bb = bdd && bdd['htg_' + p];
      return {label: p + '%' + (p === S.heatPct ? ' (selected)' : ''), bars: r ? [{name: 'Heating ' + p + '%', short: '',
        v: capH(r.total_w * hf), base: bb ? capH(bb.total_w * b.hf) : null, strong: p === S.heatPct}] : []};
    });
    var h = '<div class="card"><div class="card-head"><div><h2>Peak loads by design condition</h2>' +
      '<p class="sub">Every ASHRAE design day in the station\'s weather file. Cooling is governed by the larger of the dry-bulb (DB) and ' +
      'dew-point (DP) day; the solid bars are the selected condition' + (b ? '; black lines mark the baseline' : '') + '.</p></div></div>';
    h += '<div class="chart-pair">' + barChart(cg, 'var(--cool)', uC(), isIP() ? 1 : 0, 'Cooling') +
      barChart(hg, 'var(--heat)', uH(), 0, 'Heating', 340) + '</div>';
    h += '<p class="sub" style="margin:8px 0 0">Monthly peaks need ASHRAE monthly design conditions, which are not in the free DOE weather files. ' +
      'They will show here once that data is loaded.</p></div>';
    return h;
  }

  // ── Summary: load breakdown ─────────────────────────────────────────────
  function breakdownRows(groups, block, factor) {
    var br = C.breakdown(groups, block), total = block.total_w * factor, rows = [];
    C.COMPONENTS.concat(['ventilation', 'heat_recovery']).forEach(function (k) {
      var v = br[k] * factor;
      if (Math.abs(v) < 0.005 * Math.abs(total)) return;      // categories with no share (e.g. people on the heating day)
      rows.push({key: k, w: v, pct: total ? v / total * 100 : 0});
    });
    return rows.sort(function (a, b) { return b.w - a.w; });
  }

  function breakdownPanel(kind, g, b) {
    var cooling = kind === 'cooling', block = cooling ? g.cBlock : g.hBlock, groups = g.result.groups && g.result.groups[kind];
    var factor = cooling ? g.cf : g.hf, conv = cooling ? capC : capH, unit = cooling ? uC() : uH(), dp = cooling && isIP() ? 1 : 0;
    var h = '<div class="bd"><h3>' + (cooling ? 'Cooling' : 'Heating') + ' · ' + esc(DD_LABEL[block.key] || block.key) + '</h3>';
    if (!groups) {
      return h + '<p class="sub">' + (g.source === 'energyplus' ? 'This EnergyPlus run did not report load components.' :
        'Instant estimates will include the breakdown after the current model update. Run EnergyPlus to see it now.') + '</p></div>';
    }
    var rows = breakdownRows(groups, block, factor), base = null;
    if (b && b.result.groups && b.result.groups[kind]) {
      base = {};
      breakdownRows(b.result.groups[kind], cooling ? b.cBlock : b.hBlock, cooling ? b.cf : b.hf).forEach(function (r) { base[r.key] = r; });
    }
    // Pie slices: fixed colour per source (never by rank); walls, roof and
    // floor share one slice. Negative sources (credits) sit under the pie.
    function slices(rs) {
      var acc = {};
      rs.forEach(function (r) { var k = SLICE_OF[r.key] || 'other'; acc[k] = (acc[k] || 0) + r.w; });
      return acc;
    }
    var cur = slices(rows), prev = base ? slices(Object.keys(base).map(function (k) { return base[k]; })) : null;
    var pos = SLICE_ORDER.filter(function (k) { return cur[k] > 0; });
    var neg = SLICE_ORDER.filter(function (k) { return cur[k] < 0; });
    var gross = pos.reduce(function (t, k) { return t + cur[k]; }, 0), total = block.total_w * factor;
    var svg = '<svg class="pie" viewBox="0 0 120 120" role="img" aria-label="' + (cooling ? 'Cooling' : 'Heating') + ' peak by source">';
    var ang = -Math.PI / 2;
    pos.forEach(function (k) {
      var frac = cur[k] / gross, a1 = ang + frac * 2 * Math.PI, R = 56, r0 = 32;
      if (frac > 0.9999) {
        svg += '<circle cx="60" cy="60" r="44" fill="none" stroke="var(--s-' + k + ')" stroke-width="24"><title>' + esc(SLICE_LABEL[k]) + ' 100%</title></circle>';
      } else {
        var lg = frac > 0.5 ? 1 : 0, c = Math.cos, sn = Math.sin;
        svg += '<path d="M' + (60 + R * c(ang)) + ' ' + (60 + R * sn(ang)) + ' A' + R + ' ' + R + ' 0 ' + lg + ' 1 ' + (60 + R * c(a1)) + ' ' + (60 + R * sn(a1)) +
          ' L' + (60 + r0 * c(a1)) + ' ' + (60 + r0 * sn(a1)) + ' A' + r0 + ' ' + r0 + ' 0 ' + lg + ' 0 ' + (60 + r0 * c(ang)) + ' ' + (60 + r0 * sn(ang)) +
          'Z" fill="var(--s-' + k + ')" stroke="var(--surface)" stroke-width="1.5"><title>' + esc(SLICE_LABEL[k]) + ': ' + fmt(conv(cur[k]), dp) + ' ' + unit +
          ' (' + fmt(frac * 100, 0) + '%)</title></path>';
      }
      ang = a1;
    });
    svg += '<text x="60" y="58" text-anchor="middle" class="pie-total">' + fmt(conv(total), dp) + '</text>' +
      '<text x="60" y="71" text-anchor="middle" class="pie-unit">' + unit + ' peak</text></svg>';
    function delta(k) {
      if (!prev) return '';
      var d = conv(cur[k] || 0) - conv(prev[k] || 0);
      return Math.abs(d) > 0.05 ? ' <span class="' + (d < 0 ? 'good' : 'bad') + '">' + (d > 0 ? '+' : '−') + fmt(Math.abs(d), dp) + '</span>' : '';
    }
    h += '<div class="pie-wrap">' + svg + '<ul class="pie-key">';
    pos.forEach(function (k) {
      h += '<li><i style="background:var(--s-' + k + ')"></i><span class="pk-name">' + esc(SLICE_LABEL[k]) + '</span>' +
        '<span class="num pk-pct">' + fmt(cur[k] / gross * 100, 0) + '%</span><span class="num pk-val">' + fmt(conv(cur[k]), dp) + delta(k) + '</span></li>';
    });
    h += '</ul></div>';
    if (neg.length) {
      h += '<div class="pie-credits"><b>Reduces the peak</b> (not in the pie): ' + neg.map(function (k) {
        return esc(SLICE_LABEL[k]) + ' <span class="num">−' + fmt(Math.abs(conv(cur[k])), dp) + ' ' + unit + '</span>' + delta(k);
      }).join(' · ') + '</div>';
    }
    h += '<div class="bd-total"><span>' + (neg.length ? 'Sources ' + fmt(conv(gross), dp) + ' − credits ' + fmt(conv(gross - total), dp) + ' = peak' : 'Peak') +
      '</span><span class="num">' + fmt(conv(total), dp) + ' ' + unit + '</span></div></div>';
    return h;
  }

  function breakdownCard(g, b) {
    var h = '<div class="card"><div class="card-head"><div><h2>Where the peak load comes from</h2>' +
      '<p class="sub">Each peak split by source, at the hour the whole building peaks. Slices show each source\'s share; ' +
      'figures are in ' + (isIP() ? 'tons (cooling) and MBH (heating).' : 'kW.') + (b ? ' Coloured figures are the change from the baseline.' : '') + '</p></div></div>';
    h += '<div class="bd-pair">' + breakdownPanel('cooling', g, b) + breakdownPanel('heating', g, b) + '</div>';
    h += '<p class="sub" style="margin:10px 0 0">Method: the zone part of each peak is split in the proportions of EnergyPlus\'s Zone ' +
      'Component Load Summary; ventilation and heat recovery come from the system at the peak hour. Heating counts sensible loads only.</p></div>';
    return h;
  }

  // ── Summary: sensitivity ────────────────────────────────────────────────
  // Each input swept to the low and high end of its realistic range (the
  // trained design space), everything else as set. Bars come from an exact
  // EnergyPlus sweep when one has been run for this scenario, otherwise from
  // the trained model (marked indicative where the model failed its test).
  function sweepRanges(sc0, def) {
    var space = D.design_space.sampled, rows = [];
    Object.keys(space).forEach(function (key) {
      var sp = space[key], lo, hi;
      if (key === 'floor_plate_m2') return;            // covered by "Floors (same GFA)"
      if (key === 'north_axis_deg') { lo = 0; hi = 90; }
      else if (key === 'n_floors') {
        lo = Math.max(sp.min, Math.ceil(sc0.gfa_m2 / space.floor_plate_m2.max));
        hi = Math.min(sp.max, Math.floor(sc0.gfa_m2 / space.floor_plate_m2.min));
        if (hi <= lo) return;
      } else if (sp.scale_of_default) { lo = def[key] * sp.scale_of_default[0]; hi = def[key] * sp.scale_of_default[1]; }
      else if (sp.offset_of_default) { lo = def[key] + sp.offset_of_default[0]; hi = def[key] + sp.offset_of_default[1]; }
      else { lo = sp.min; hi = sp.max; }
      // Keep a deadband: heating at least 1 C below cooling, as in training.
      if (key === 't_heat_c') hi = Math.min(hi, sc0.t_cool_c - 1);
      if (key === 't_cool_c') lo = Math.max(lo, sc0.t_heat_c + 1);
      if (key === 'oa_multiplier' && !(def.oa_per_person_ls > 0) && !(def.oa_per_area_ls_m2 > 0)) return;
      if (key === 'oa_ach' && !(def.oa_ach > 0)) return;
      if (!(hi > lo)) return;
      rows.push({key: key, lo: lo, hi: hi});
    });
    return rows;
  }

  // Ranges for Top measures and the exact sweeps: window area keeps the
  // goal finder's minimum (OPT_WWR_MIN, or the lower limit set in its lever
  // table). The goal finder itself reads sweepRanges, so it can still go lower.
  function wwrFloorNow() {
    var cfg = (S.opt && S.opt.levers && S.opt.levers.wwr) || {};
    return cfg.lo !== undefined && cfg.lo !== '' && !isNaN(+cfg.lo) ? +cfg.lo : OPT_WWR_MIN;
  }
  function measureRanges(sc0, def) {
    return sweepRanges(sc0, def).map(function (r) {
      if (r.key !== 'wwr') return r;
      return {key: r.key, lo: Math.max(r.lo, wwrFloorNow()), hi: r.hi};
    }).filter(function (r) { return r.hi > r.lo; });
  }

  function sweepScenario(sc0, def, key, v) {
    var sc = JSON.parse(JSON.stringify(sc0));
    if (key === 'oa_multiplier') { sc.oa_per_person_ls = def.oa_per_person_ls * v; sc.oa_per_area_ls_m2 = def.oa_per_area_ls_m2 * v; }
    else sc[key] = (D.fields[key] || {}).int ? Math.round(v) : v;
    return sc;
  }

  // Governing peak (W) for the selected percentiles from a design-day total map.
  function govFromTotals(t, heating) {
    if (heating) return t['htg_' + S.heatPct];
    var a = t['clg_db_' + S.coolPct], b = t['clg_dp_' + S.coolPct];
    return Math.max(a || 0, b || 0);
  }

  function sensitivityCard(mode) {
    mode = mode || 'list';
    var mk = modelKeyFor(S.type, S.station), m = mk && SUR[mk], heating = S.tzLoad === 'heating';
    var engineOn = S.engine && S.engine.available, hash = scenarioHash(S.sc), sc0 = S.sc, def = S.defaults;
    var ep = S.epSens && S.epSens.hash === hash && S.epSens.done ? S.epSens : null;
    var head = mode === 'tech' ? '<div class="card"><h2>Each input at both ends of its range (' + (heating ? 'heating' : 'cooling') + ')</h2>' :
      '<section class="card r-card" id="ranked"><div class="r-head"><h2>Top 5 measures to reduce peak load</h2>' +
      seg('tzLoad', [['cooling', 'Cooling'], ['heating', 'Heating']], S.tzLoad).replace('class="seg"', 'class="seg dark"') + '</div>';
    var close = mode === 'tech' ? '</div>' : '</section>';
    var unit = heating ? uH() : uC(), dp = heating || !isIP() ? 0 : 1;
    var conv = heating ? sc0.gfa_m2 / 1000 * (isIP() ? C.MBH_PER_KW : 1) * sc0.heating_sizing_factor
      : sc0.gfa_m2 / 1000 / (isIP() ? C.KW_PER_TON : 1) * sc0.cooling_sizing_factor;
    var rows = measureRanges(sc0, def), notes = '', source, basePeak = null;
    if (ep) {
      var b0 = govFromTotals(ep.base, heating);
      basePeak = b0 / sc0.gfa_m2 * conv;
      rows = rows.filter(function (r) { return ep.runs[r.key]; }).map(function (r) {
        var x = ep.runs[r.key];
        return {key: r.key, lo: r.lo, hi: r.hi, dl: (govFromTotals(x.lo, heating) - b0) / sc0.gfa_m2 * conv,
          dh: (govFromTotals(x.hi, heating) - b0) / sc0.gfa_m2 * conv};
      });
      source = '<span class="badge ep">EnergyPlus sweep</span>';
    } else if (m) {
      var res = C.surrogateResult(m, ms(sc0));
      if (res.incompatible) return head + '<p class="sub">The trained model is from an older version of the tool; refit it.</p>' + close;
      var g = governed(res, sc0), out = (heating ? g.hKey : g.cKey) + '|total_w_m2';
      if (!m.outputs[out]) return head + '' + close;
      // Cooling is sized by whichever cooling day peaks higher, and a change
      // can move the peak from the humid day to the hot dry day (or back):
      // take the larger of the two after every move, as the optimizer does.
      var outs = heating ? [out] : ['clg_db_' + S.coolPct + '|total_w_m2', 'clg_dp_' + S.coolPct + '|total_w_m2'].filter(function (k) { return m.outputs[k]; });
      var peakOf = function (sc) { var p = C.predict(m, ms(sc)).perM2; return Math.max.apply(null, outs.map(function (k) { return p[k]; })); };
      var failed = C.failedTest(m, S.type, ms(sc0));
      if (failed) {
        notes += '<div class="note warn">The model for this type and station missed the accuracy limit (' + fmt(failed.worst, 1) +
          '%), so these bars are indicative: the direction and ranking are a guide, the sizes are not. Run the exact sweep below for EnergyPlus figures.</div>';
      }
      if (res.fixedDiffs.length) {
        notes += '<div class="note warn">You have changed inputs the model held fixed (' + res.fixedDiffs.map(function (d) { return esc(ADIA_LABEL[d.input] || d.input); }).join(', ') +
          '); the bars are for the trained values of those inputs. Run the exact sweep below for EnergyPlus figures.</div>';
      }
      var base = peakOf(sc0);
      basePeak = base * conv;
      rows = rows.map(function (r) {
        var at = function (v) { return (peakOf(sweepScenario(sc0, def, r.key, v)) - base) * conv; };
        return {key: r.key, lo: r.lo, hi: r.hi, dl: at(r.lo), dh: at(r.hi)};
      });
      source = '<span class="badge sur">' + (failed ? 'Indicative estimate' : 'Instant estimate') + '</span>';
    } else {
      if (mk && SUR_INDEX[mk]) { loadModel(mk); return head + '<p class="sub">Loading the trained model…</p>' + close; }
      rows = [];
    }
    var nRuns = 1 + 2 * measureRanges(sc0, def).length;
    var sweepBtn = '<div class="actions"><button class="btn" type="button" id="b-epsens"' + (engineOn && !S.epSensRunning ? '' : ' disabled') + '>' +
      (S.epSensRunning ? 'Running EnergyPlus sweep… ' + S.epSensRunning.done + ' of ' + S.epSensRunning.total :
        (ep ? 'Re-run exact sweep' : 'Run exact sweep in EnergyPlus (' + nRuns + ' runs)')) + '</button></div>' +
      (S.epSensError ? '<div class="note bad">' + esc(S.epSensError) + '</div>' : '') +
      (!engineOn ? '<p class="sub" style="margin-top:6px">' + esc((S.engine && S.engine.reason) || 'EnergyPlus cannot run in this browser.') + '</p>' : '');
    if (!rows.length) {
      return head + '<p class="sub">No trained model for this building type and station, so there is no instant sensitivity. ' +
        'Run the exact sweep (For engineers) to get it from EnergyPlus.</p>' + (mode === 'tech' ? sweepBtn : '') + close;
    }
    rows.forEach(function (r) { r.span = Math.abs(r.dh - r.dl); });
    // Inputs with no effect (e.g. lighting on the heating design day) are left out.
    var small = heating ? 0.5 : 0.05;
    rows = rows.filter(function (r) { return r.span >= small; }).sort(function (a, b) { return b.span - a.span; }).slice(0, 10);
    var mx = Math.max.apply(null, rows.map(function (r) { return Math.max(Math.abs(r.dl), Math.abs(r.dh)); })) || 1;
    var load = heating ? 'heating' : 'cooling';
    // Plain view: for each input, the end of its range that lowers the peak,
    // phrased as an action, ranked by how much it saves.
    var opps = [];
    rows.forEach(function (r) {
      var best = r.dl <= r.dh ? {v: r.lo, d: r.dl} : {v: r.hi, d: r.dh};
      if (best.d < -(heating ? 0.5 : 0.05)) opps.push({key: r.key, v: best.v, d: best.d});
    });
    opps.sort(function (a, b) { return a.d - b.d; });
    // Measures the user removed (an input they can't change) drop out of the
    // list; the next one moves up. The technical view still shows every input.
    var hiddenNow = mode === 'list' ? opps.filter(function (o) { return S.hiddenMeasures[o.key]; }) : [];
    if (mode === 'list') opps = opps.filter(function (o) { return !S.hiddenMeasures[o.key]; });
    opps = opps.slice(0, mode === 'tech' ? 8 : 5);
    var omx = opps.length ? -opps[0].d : 1;
    if (mode === 'list') {
      var hl = head + '<p class="sub">' + source + ' Each change tried on its own, with everything else as you set it. ' +
        '<b>Apply</b> sets it on the left.</p>' + notes;
      if (!opps.length) return hl + '<div class="empty-state">' + (hiddenNow.length ? 'No measures left: the rest are removed. <button type="button" class="linklike" id="b-show-measures">Show all</button>' :
        'Nothing left to improve: every input is already at the end of its realistic range that lowers this peak.') + '</div>' + close;
      hl += measureLegend() + '<ol class="ranked">';
      opps.forEach(function (o, i) {
        var pc = basePeak ? -o.d / basePeak * 100 : null;
        var mg = measureGroup(o.key, heating), mgName = MEASURE_GROUPS.filter(function (g) { return g[0] === mg; })[0][1];
        hl += '<li><span class="rk mg-' + mg + '" title="' + esc(mgName) + '"><span class="sr">' + esc(mgName) + ', </span>' + (i + 1) + '</span><div class="rk-text"><b>' + plainAction(o.key, o.v, heating) + '</b>' +
          '<span class="rk-hint">' + esc(SWEEP_LABELS[o.key]) + ': ' + sweepValue(o.key, leverValueNow(o.key)) + ' → ' + sweepValue(o.key, o.v) + '</span></div>' +
          '<div class="rk-bar"><span class="' + load + '" style="width:' + (-o.d / omx * 100) + '%"></span></div>' +
          '<div class="rk-val"><b>' + (pc != null ? '−' + fmt(pc, 0) + '%' : '') + '</b><span>−' + fmt(-o.d, dp) + ' ' + unit + '</span></div>' +
          '<div class="rk-act"><button type="button" class="btn secondary sm" data-apply="' + o.key + '" data-apply-v="' + o.v + '">Apply</button>' +
          '<button type="button" class="rk-x" data-hide-measure="' + o.key + '" title="Remove from the list (can\'t change this)" aria-label="Remove ' +
          esc(SWEEP_LABELS[o.key]) + ' from the list">×</button></div></li>';
      });
      var hidKeys = Object.keys(S.hiddenMeasures).filter(function (k) { return S.hiddenMeasures[k]; });
      var hidLine = hidKeys.length ? '<p class="rk-hidden">Removed: ' + hidKeys.map(function (k) { return esc(SWEEP_LABELS[k] || k); }).join(', ') +
        ' · <button type="button" class="linklike" id="b-show-measures">Show all</button></p>' : '';
      return hl + '</ol>' + hidLine + (heating ? '<p class="sub">No sun and nobody inside on the coldest morning, so people, lighting, equipment and sun ' +
        'cannot lower the heating peak.</p>' : '') + close;
    }
    var h = head + '<p class="sub">' + source + ' Every input swept to the low and high end of its realistic range, everything else as set. ' +
      '<span class="good">Green</span>: the peak goes down; <span class="bad">red</span>: it goes up.</p>' + notes;
    // Technical view: both ends of every range, as before.
    h += '<div class="tz">';
    rows.forEach(function (r) {
      function bar(d) {
        var w = Math.abs(d) / mx * 50, left = d < 0 ? 50 - w : 50;
        return '<div class="bar ' + (d < 0 ? 'neg' : 'pos') + '" style="left:' + left + '%;width:' + w + '%"></div>';
      }
      function effect(v, d) {
        var cls = d < 0 ? 'good' : (d > 0 ? 'bad' : '');
        return 'At ' + sweepValue(r.key, v) + ': <b class="' + cls + '">' + (d > 0 ? '+' : (d < 0 ? '−' : '')) +
          fmt(Math.abs(d), dp) + ' ' + unit + '</b>';
      }
      var now = sweepNow(r.key);
      h += '<div class="tz-row"><div class="tz-name">' + esc(SWEEP_LABELS[r.key]) +
        (now !== null ? ' <span class="tz-now">now ' + now + '</span>' : '') + '</div>' +
        '<div class="bar-wrap"><div class="axis"></div>' + bar(r.dl) + bar(r.dh) + '</div>' +
        '<div class="tz-meta">' + effect(r.lo, r.dl) + ' &nbsp;·&nbsp; ' + effect(r.hi, r.dh) + '</div></div>';
    });
    return h + '</div>' + sweepBtn + close;
  }

  // ── Mixed use: top measures ─────────────────────────────────────────────
  // Whole-building (shell) inputs move every use together, within the range
  // every use's model was trained on (the overlap of their ranges); a use's
  // program inputs move that use only, within its own range. The peak is the
  // blend the result card shows: each use's load weighted by share and added
  // per design day (hour by hour for EnergyPlus runs), then the governing day.
  function isProgKey(k) { return k === 'oa_multiplier' || PROGRAM_FIELDS.indexOf(k) >= 0; }
  function mixParts() {
    syncActive();
    return S.mix.uses.map(function (u, i) { return {u: u, i: i, sc: useScenario(i), def: typeDefaults(u.type).scenario}; });
  }
  function mixCandidates(parts, ranges) {
    ranges = ranges || measureRanges;
    var shell = {}, prog = [], out = [];
    parts.forEach(function (p) {
      ranges(p.sc, p.def).forEach(function (r) {
        if (isProgKey(r.key)) { if (p.u.share > 0) prog.push({id: p.u.type + '|' + r.key, key: r.key, use: p.i, lo: r.lo, hi: r.hi}); return; }
        var x = shell[r.key];
        if (!x) shell[r.key] = {lo: r.lo, hi: r.hi, n: 1};
        else { x.lo = Math.max(x.lo, r.lo); x.hi = Math.min(x.hi, r.hi); x.n++; }
      });
    });
    Object.keys(shell).forEach(function (k) {
      var x = shell[k];
      if (x.n === parts.length && x.hi > x.lo) out.push({id: k, key: k, use: null, lo: x.lo, hi: x.hi});
    });
    return out.concat(prog);
  }
  // The scenario of use j with candidate c at value v (unchanged if c is another use's).
  function mixCandScenario(p, c, v) { return c.use === null || c.use === p.i ? sweepScenario(p.sc, p.def, c.key, v) : p.sc; }
  function mixHash(parts) { return parts.map(function (p) { return scenarioHash(p.sc); }).join(','); }
  function measureLabel(id) {
    var b = id.split('|');
    return b.length === 2 ? shortLabel(b[0]) + ': ' + (SWEEP_LABELS[b[1]] || b[1]) : (SWEEP_LABELS[id] || id);
  }
  // Blended governing peak (W) from one result per use.
  function mixGov(parts, results, heating) {
    var r = C.blendResults(parts.map(function (p, j) { return {result: results[j], share: p.u.share / 100}; })), t = {};
    Object.keys(r.dd).forEach(function (k) { t[k] = r.dd[k].total_w; });
    return govFromTotals(t, heating);
  }

  function mixSensitivityCard() {
    var heating = S.tzLoad === 'heating', sc0 = S.sc, engineOn = S.engine && S.engine.available;
    var head = '<section class="card r-card" id="ranked"><div class="r-head"><h2>Top 5 measures to reduce peak load</h2>' +
      seg('tzLoad', [['cooling', 'Cooling'], ['heating', 'Heating']], S.tzLoad).replace('class="seg"', 'class="seg dark"') + '</div>', close = '</section>';
    if (mixEmpty()) return head + '<p class="sub">Add the uses above to see the measures.</p>' + close;
    var parts = mixParts(), cands = mixCandidates(parts), hash = mixHash(parts);
    var unit = heating ? uH() : uC(), dp = heating || !isIP() ? 0 : 1;
    var conv = heating ? sc0.gfa_m2 / 1000 * (isIP() ? C.MBH_PER_KW : 1) * sc0.heating_sizing_factor
      : sc0.gfa_m2 / 1000 / (isIP() ? C.KW_PER_TON : 1) * sc0.cooling_sizing_factor;
    var ep = S.epMix && S.epMix.hash === hash && S.epMix.done ? S.epMix : null;
    var rows = [], notes = '', source = '', basePeak = null, why = '';
    if (ep) {
      var b0 = mixGov(parts, ep.base, heating);
      basePeak = b0 / sc0.gfa_m2 * conv;
      cands.forEach(function (c) {
        var x = ep.runs[c.id];
        if (!x || !x.lo || !x.hi) return;
        var at = function (side) { return (mixGov(parts, parts.map(function (p, j) { return x[side][j] || ep.base[j]; }), heating) - b0) / sc0.gfa_m2 * conv; };
        rows.push({c: c, dl: at('lo'), dh: at('hi')});
      });
      source = '<span class="badge ep">EnergyPlus sweep</span>';
    } else {
      var models = parts.map(function (p) { var k = modelKeyFor(p.u.type, S.station); return {key: k, m: k && SUR[k]}; });
      var loading = models.filter(function (x) { return !x.m && x.key && SUR_INDEX[x.key]; });
      if (loading.length) { loading.forEach(function (x) { loadModel(x.key); }); return head + '<p class="sub">Loading the trained models…</p>' + close; }
      var missing = parts.filter(function (p, j) { return !models[j].m; });
      var fixed = parts.filter(function (p, j) { var r = models[j].m && C.surrogateResult(models[j].m, ms(p.sc)); return r && (r.incompatible || r.fixedDiffs.length); });
      if (missing.length) why = 'There is no trained model for ' + missing.map(function (p) { return shortLabel(p.u.type); }).join(', ') + ' at this station.';
      else if (fixed.length) why = 'You have changed inputs the trained model of ' + fixed.map(function (p) { return shortLabel(p.u.type); }).join(', ') + ' held fixed.';
      if (!why) {
        var outs = heating ? ['htg_' + S.heatPct + '|total_w_m2'] : ['clg_db_' + S.coolPct + '|total_w_m2', 'clg_dp_' + S.coolPct + '|total_w_m2'];
        outs = outs.filter(function (k) { return models.every(function (x) { return x.m.outputs[k]; }); });
        if (!outs.length) why = 'The trained models do not cover this design day.';
        else {
          var basePer = parts.map(function (p, j) { return C.predict(models[j].m, ms(p.sc)).perM2; });
          var peakOf = function (per) {
            return Math.max.apply(null, outs.map(function (k) { return per.reduce(function (s, x, j) { return s + parts[j].u.share / 100 * x[k]; }, 0); }));
          };
          var base = peakOf(basePer);
          basePeak = base * conv;
          cands.forEach(function (c) {
            var at = function (v) {
              var per = parts.map(function (p, j) { return c.use === null || c.use === j ? C.predict(models[j].m, ms(mixCandScenario(p, c, v))).perM2 : basePer[j]; });
              return (peakOf(per) - base) * conv;
            };
            rows.push({c: c, dl: at(c.lo), dh: at(c.hi)});
          });
          var failed = parts.filter(function (p, j) { return C.failedTest(models[j].m, p.u.type, ms(p.sc)); });
          if (failed.length) notes += '<div class="note warn">The model for ' + failed.map(function (p) { return shortLabel(p.u.type); }).join(', ') +
            ' missed the accuracy limit at this station, so these figures are indicative: the direction and ranking are a guide, the sizes are not. Run the exact sweep below for EnergyPlus figures.</div>';
          source = '<span class="badge sur">' + (failed.length ? 'Indicative estimate' : 'Instant estimate') + '</span>';
        }
      }
    }
    // The exact sweep: one run per use for the base (reused from Run full
    // simulation when it matches), a whole-building input re-runs every use,
    // a use's input re-runs that use only.
    var nRuns = mixSweepJobs(parts, cands).length;
    var btn = '<div class="actions"><button class="btn secondary" type="button" id="b-epmix"' + (engineOn && !S.epMixRunning ? '' : ' disabled') + '>' +
      (S.epMixRunning ? 'Running EnergyPlus sweep… ' + S.epMixRunning.done + ' of ' + S.epMixRunning.total :
        (ep ? 'Re-run exact sweep' : 'Run exact sweep in EnergyPlus (' + nRuns + ' runs)')) + '</button></div>' +
      (S.epMixError ? '<div class="note bad">' + esc(S.epMixError) + '</div>' : '') +
      (!engineOn ? '<p class="sub" style="margin-top:6px">' + esc((S.engine && S.engine.reason) || 'EnergyPlus cannot run in this browser.') + '</p>' : '');
    if (why) return head + '<p class="sub">' + esc(why) + ' No instant estimate for the mix; run the exact sweep to get the measures from EnergyPlus.</p>' + btn + close;
    var small = heating ? 0.5 : 0.05, load = heating ? 'heating' : 'cooling', opps = [];
    rows.forEach(function (r) {
      var best = r.dl <= r.dh ? {v: r.c.lo, d: r.dl} : {v: r.c.hi, d: r.dh};
      if (best.d < -small) opps.push({c: r.c, v: best.v, d: best.d});
    });
    opps.sort(function (a, b) { return a.d - b.d; });
    var hiddenNow = opps.filter(function (o) { return S.hiddenMeasures[o.c.id]; });
    opps = opps.filter(function (o) { return !S.hiddenMeasures[o.c.id]; }).slice(0, 5);
    var hl = head + '<p class="sub">' + source + ' Each change tried on its own, with everything else as you set it. ' +
      '<b>Apply</b> sets it on the left.</p>' + notes;
    if (!opps.length) {
      hl += '<div class="empty-state">' + (hiddenNow.length ? 'No measures left: the rest are removed. <button type="button" class="linklike" id="b-show-measures">Show all</button>' :
        'Nothing left to improve: every input is already at the end of its realistic range that lowers this peak.') + '</div>';
      return hl + btn + close;
    }
    var omx = -opps[0].d;
    hl += measureLegend() + '<ol class="ranked">';
    opps.forEach(function (o, i) {
      var c = o.c, p = c.use === null ? parts[0] : parts[c.use], pc = basePeak ? -o.d / basePeak * 100 : null;
      var mg = measureGroup(c.key, heating), mgName = MEASURE_GROUPS.filter(function (g) { return g[0] === mg; })[0][1];
      var who = c.use === null ? '<span class="tag">whole building</span> ' : '<span class="tag mu-tag"><i class="dot" style="background:' +
        USE_COLORS[c.use % USE_COLORS.length] + '"></i>' + esc(shortLabel(p.u.type)) + '</span> ';
      hl += '<li><span class="rk mg-' + mg + '" title="' + esc(mgName) + '"><span class="sr">' + esc(mgName) + ', </span>' + (i + 1) + '</span><div class="rk-text"><b>' +
        who + plainAction(c.key, o.v, heating, p.sc, p.def) + '</b>' +
        '<span class="rk-hint">' + esc(measureLabel(c.id)) + ': ' + sweepValue(c.key, leverValueNow(c.key, p.sc, p.def)) + ' → ' + sweepValue(c.key, o.v) + '</span></div>' +
        '<div class="rk-bar"><span class="' + load + '" style="width:' + (-o.d / omx * 100) + '%"></span></div>' +
        '<div class="rk-val"><b>' + (pc != null ? '−' + fmt(pc, 0) + '%' : '') + '</b><span>−' + fmt(-o.d, dp) + ' ' + unit + '</span></div>' +
        '<div class="rk-act"><button type="button" class="btn secondary sm" data-apply="' + c.key + '" data-apply-v="' + o.v + '"' +
        (c.use === null ? '' : ' data-apply-use="' + c.use + '"') + '>Apply</button>' +
        '<button type="button" class="rk-x" data-hide-measure="' + esc(c.id) + '" title="Remove from the list (can\'t change this)" aria-label="Remove ' +
        esc(measureLabel(c.id)) + ' from the list">×</button></div></li>';
    });
    var hidKeys = Object.keys(S.hiddenMeasures).filter(function (k) { return S.hiddenMeasures[k]; });
    var hidLine = hidKeys.length ? '<p class="rk-hidden">Removed: ' + hidKeys.map(function (k) { return esc(measureLabel(k)); }).join(', ') +
      ' · <button type="button" class="linklike" id="b-show-measures">Show all</button></p>' : '';
    return hl + '</ol>' + hidLine + (heating ? '<p class="sub">No sun and nobody inside on the coldest morning, so people, lighting, equipment and sun ' +
      'cannot lower the heating peak.</p>' : '') + btn + close;
  }

  function mixSweepJobs(parts, cands) {
    var jobs = [];
    parts.forEach(function (p, j) {
      var e = S.mixEp[p.u.type];
      if (!(e && e.hash === scenarioHash(p.sc))) jobs.push({id: null, j: j, sc: p.sc});
    });
    cands.forEach(function (c) {
      ['lo', 'hi'].forEach(function (side) {
        parts.forEach(function (p, j) {
          if (c.use === null || c.use === j) jobs.push({id: c.id, side: side, j: j, sc: mixCandScenario(p, c, c[side])});
        });
      });
    });
    return jobs;
  }
  function runEpSweepMix() {
    var parts = mixParts(), cands = mixCandidates(parts), jobs = mixSweepJobs(parts, cands);
    var out = {hash: mixHash(parts), base: parts.map(function (p) {
      var e = S.mixEp[p.u.type];
      return e && e.hash === scenarioHash(p.sc) ? C.energyplusResult(e.run) : null;
    }), runs: {}, done: false};
    var next = 0, active = 0, failed = null;
    S.epMix = out; S.epMixError = null; S.epMixRunning = {done: 0, total: jobs.length}; render();
    function launch() {
      while (active < window.EPBrowser.maxParallel && next < jobs.length && !failed) {
        (function (job) {
          active++;
          engineRun(engineInput(job.sc)).then(function (run) {
            active--;
            if (!run.ok) failed = run.error || 'EnergyPlus run failed';
            else {
              var r = C.energyplusResult(run);
              if (job.id === null) { out.base[job.j] = r; S.mixEp[job.sc.type] = {hash: scenarioHash(job.sc), run: run}; }
              else ((out.runs[job.id] = out.runs[job.id] || {})[job.side] = out.runs[job.id][job.side] || {})[job.j] = r;
            }
            S.epMixRunning.done++; finish();
          }).catch(function (e) { active--; failed = 'EnergyPlus could not start in this browser: ' + e.message; finish(); });
        })(jobs[next++]);
      }
    }
    function finish() {
      if (failed && active === 0) { S.epMixRunning = null; S.epMixError = 'Sweep stopped: ' + failed; S.epMix = null; render(); return; }
      if (next >= jobs.length && active === 0) { out.done = true; S.epMixRunning = null; render(); return; }
      render(); launch();
    }
    launch();
  }

  // One sweep result as something a design team can act on.
  function plainAction(key, v, heating, sc, def) {
    def = def || S.defaults;
    var now = leverValueNow(key, sc, def), up = v > now, sv = sweepValue(key, v);
    var A = {
      wwr: up ? 'Increase window area to ' + sv + ' of the wall' : 'Reduce window area to ' + sv + ' of the wall',
      shgc: up ? 'Use higher solar-gain glass (SHGC ' + sv + ')' : 'Use lower solar-gain glass (SHGC ' + sv + ')',
      win_u: up ? 'Use less insulating windows (' + sv + ')' : 'Use better-insulated windows (' + sv + ')',
      wall_u: up ? 'Use less wall insulation (' + sv + ')' : 'Insulate walls better (' + sv + ')',
      roof_u: up ? 'Use less roof insulation (' + sv + ')' : 'Insulate the roof better (' + sv + ')',
      overhang_pf: up ? 'Add window shading overhangs (projection factor ' + sv + ')' : 'Remove shading overhangs',
      lpd_w_m2: up ? 'Raise lighting power to ' + sv : 'Lower lighting power to ' + sv,
      epd_w_m2: up ? 'Raise equipment power to ' + sv : 'Lower equipment power to ' + sv + ' <span class="tag">depends on use</span>',
      m2_per_person: up ? 'Fewer people: ' + sv + ' <span class="tag">depends on use</span>' : 'More people: ' + sv,
      oa_multiplier: up ? 'Increase outdoor air to ' + sv : 'Reduce outdoor air to ' + sv + (v < 1 ? ' <span class="tag">below code rate</span>' : ''),
      oa_ach: up ? 'Increase outdoor air to ' + sv : 'Reduce outdoor air to ' + sv + (v < def.oa_ach ? ' <span class="tag">below the type default</span>' : ''),
      erv_sensible_eff: up ? 'Add heat recovery (sensible, ' + sv + ' effective)' : 'Less heat recovery (' + sv + ')',
      erv_latent_eff: up ? 'Add heat and moisture recovery (latent, ' + sv + ' effective)' : 'Less moisture recovery (' + sv + ')',
      infiltration_ach: up ? 'Leakier envelope (' + sv + ')' : 'Tighter, less leaky envelope (' + sv + ')',
      t_cool_c: up ? 'Raise the cooling setpoint to ' + sv : 'Lower the cooling setpoint to ' + sv,
      t_heat_c: up ? 'Raise the heating setpoint to ' + sv : 'Lower the heating setpoint to ' + sv,
      n_floors: 'Stack the same floor area on ' + sv,
      aspect_ratio: (up ? 'Make the plan longer and narrower' : 'Make the plan more compact') + ' (' + fmt(v, 1) + ' : 1)',
      north_axis_deg: 'Rotate the building to ' + sv
    };
    return A[key] || esc(SWEEP_LABELS[key]) + ' → ' + sv;
  }

  // Exact sensitivity: the base scenario plus each input at its low and high
  // value, run through EnergyPlus two at a time (the server's limit).
  function runEpSweep() {
    var sc0 = JSON.parse(JSON.stringify(S.sc)), def = S.defaults, hash = scenarioHash(sc0);
    var jobs = [{key: null, sc: sc0}];
    measureRanges(sc0, def).forEach(function (r) {
      jobs.push({key: r.key, side: 'lo', sc: sweepScenario(sc0, def, r.key, r.lo)});
      jobs.push({key: r.key, side: 'hi', sc: sweepScenario(sc0, def, r.key, r.hi)});
    });
    var out = {hash: hash, base: null, runs: {}, done: false}, next = 0, active = 0, failed = null;
    S.epSens = out; S.epSensError = null; S.epSensRunning = {done: 0, total: jobs.length}; render();
    function totals(run) {
      var t = {};
      Object.keys(run.design_days).forEach(function (k) { t[k] = run.design_days[k].block.total_w; });
      return t;
    }
    function launch() {
      while (active < window.EPBrowser.maxParallel && next < jobs.length && !failed) {
        (function (job) {
          active++;
          var body = engineInput(job.sc);
          engineRun(body)
            .then(function (run) {
              var x = {run: run};
              active--;
              if (!x.run.ok) failed = x.run.error || 'EnergyPlus run failed';
              else if (job.key === null) out.base = totals(x.run);
              else (out.runs[job.key] = out.runs[job.key] || {})[job.side] = totals(x.run);
              S.epSensRunning.done++;
              finish();
            })
            .catch(function (e) { active--; failed = 'EnergyPlus could not start in this browser: ' + e.message; finish(); });
        })(jobs[next++]);
      }
    }
    function finish() {
      if (failed && active === 0) { S.epSensRunning = null; S.epSensError = 'Sweep stopped: ' + failed; S.epSens = null; render(); return; }
      if (next >= jobs.length && active === 0) {
        Object.keys(out.runs).forEach(function (k) { if (!out.runs[k].lo || !out.runs[k].hi) delete out.runs[k]; });
        out.done = true; S.epSensRunning = null; render(); return;
      }
      render(); launch();
    }
    launch();
  }

  // ── Summary: reach a target (optimizer) ─────────────────────────────────
  // Searches the trained model for lever settings that cut the selected peaks
  // by the user's target (web/core.js optimize). Ranges default to the trained
  // design space and can only be narrowed, so every option stays inside it.
  function leverValueNow(key, sc, def) {
    sc = sc || S.sc; def = def || S.defaults;
    if (key === 'oa_multiplier') {
      if (def.oa_per_person_ls > 0) return sc.oa_per_person_ls / def.oa_per_person_ls;
      if (def.oa_per_area_ls_m2 > 0) return sc.oa_per_area_ls_m2 / def.oa_per_area_ls_m2;
      return 1;
    }
    return sc[key];
  }

  // Program inputs (set by the client's use, not the design) start switched
  // off; outdoor air can't go below the code rate (the type's default), and
  // window area below OPT_WWR_MIN, unless the user lowers that limit.
  var PROGRAM_LEVERS = ['epd_w_m2', 'm2_per_person'];
  // Design choice, not a code value: options keep at least a quarter of the
  // wall glazed (daylight and views). Editable in the optimizer's lever table.
  var OPT_WWR_MIN = 0.25;
  function codeFloor(key, def) {
    if (key === 'oa_multiplier') return 1;
    if (key === 'oa_ach') return (def || S.defaults).oa_ach;
    if (key === 'wwr') return OPT_WWR_MIN;
    return null;
  }

  // Lever bounds and costs are stored in SI; shown in the selected units.
  function leverDisp(key, v) {
    if (key === 'infiltration_ach') { var lq = achToFacade(S.sc, v); return lq == null ? 0 : isIP() ? +toIP('L/s-m2', lq).toFixed(4) : +lq.toFixed(3); }
    var u = unitOf(key);
    return isIP() && UNITS[u] ? +toIP(u, v).toFixed(UNITS[u].dp + 1) : +(+v).toFixed(3);
  }
  function leverStep(key) {
    if (key === 'infiltration_ach') return isIP() ? 0.01 : 0.05;
    var st = null;
    GROUPS.forEach(function (g) { g.fields.forEach(function (f) { if (f[0] === key) st = f[3]; }); });
    if (key === 'oa_multiplier') st = 0.05;
    return dispStep(unitOf(key), st || 0.01);
  }
  function leverFromDisp(key, v) {
    var u = unitOf(key), x = parseFloat(v);
    if (v === '' || isNaN(x)) return v;
    if (key === 'infiltration_ach') return facadeToAch(S.sc, isIP() ? fromIP('L/s-m2', x) : x);
    return isIP() && UNITS[u] ? fromIP(u, x) : x;
  }
  function leverCostDisp(key, c) {
    var u = UNITS[unitOf(key)], x = parseFloat(c);
    if (c === '' || c === undefined || isNaN(x)) return '';
    return isIP() && u ? +(x / u.k).toFixed(2) : x;
  }

  // Levers: one building's inputs, or for mixed use the whole-building inputs
  // (every use moves together) plus each use's own ("type|key", as in Top
  // measures). Each carries the real input (real), its use (null = all) and
  // that use's scenario and defaults.
  function optLevers() {
    var o = S.opt, src;
    if (S.mix) {
      var parts = mixEmpty() ? [] : mixParts();
      src = parts.length ? mixCandidates(parts, sweepRanges).map(function (c) {
        var p = c.use === null ? parts[0] : parts[c.use];
        return {key: c.id, real: c.key, use: c.use, sc: p.sc, def: p.def, lo: c.lo, hi: c.hi};
      }) : [];
    } else {
      src = sweepRanges(S.sc, S.defaults).map(function (r) { return {key: r.key, real: r.key, use: null, sc: S.sc, def: S.defaults, lo: r.lo, hi: r.hi}; });
    }
    return src.map(function (r) {
      var cfg = o.levers[r.key] || {}, v0 = leverValueNow(r.real, r.sc, r.def), floor = codeFloor(r.real, r.def);
      var lo = cfg.lo !== undefined && cfg.lo !== '' ? Math.max(r.lo, +cfg.lo) : (floor != null ? Math.max(r.lo, floor) : r.lo);
      var hi = cfg.hi !== undefined && cfg.hi !== '' ? Math.min(r.hi, +cfg.hi) : r.hi;
      return {key: r.key, real: r.real, use: r.use, sc: r.sc, def: r.def, v0: v0, lo: Math.min(lo, v0), hi: Math.max(hi, v0), trainedLo: r.lo, trainedHi: r.hi,
        int: !!(D.fields[r.real] || {}).int, on: cfg.on !== undefined ? cfg.on : PROGRAM_LEVERS.indexOf(r.real) < 0, cost: parseFloat(cfg.cost) > 0 ? parseFloat(cfg.cost) : 0};
    });
  }

  // The trained model of each use, with its share (one use: share 1), or null
  // while one is missing or loading.
  function optModels() {
    if (!S.mix) {
      var mk = modelKeyFor(S.type, S.station), m = mk && SUR[mk];
      return m ? [{m: m, share: 1, i: null, sc: S.sc, type: S.type}] : null;
    }
    if (mixEmpty()) return null;
    var out = [];
    for (var parts = mixParts(), j = 0; j < parts.length; j++) {
      var k = modelKeyFor(parts[j].u.type, S.station), mm = k && SUR[k];
      if (!mm) { if (k && SUR_INDEX[k]) loadModel(k); return null; }
      out.push({m: mm, share: parts[j].u.share / 100, i: j, sc: parts[j].sc, def: parts[j].def, type: parts[j].u.type});
    }
    return out;
  }
  function optHash() {
    return (S.mix ? mixHash(mixParts()) + '|' + S.mix.uses.map(function (u) { return u.share.toFixed(3); }).join(',') : scenarioHash(S.sc)) +
      '|' + S.coolPct + '|' + S.heatPct;
  }
  function levLabel(l) {
    return (l.use === null || !S.mix || !S.mix.uses[l.use] ? '' : shortLabel(S.mix.uses[l.use].type) + ': ') + (SWEEP_LABELS[l.real] || l.real);
  }
  function levTag(l) {
    if (!S.mix) return '';
    return l.use === null ? '<span class="tag">whole building</span> ' : '<span class="tag mu-tag"><i class="dot" style="background:' +
      USE_COLORS[l.use % USE_COLORS.length] + '"></i>' + esc(shortLabel(S.mix.uses[l.use].type)) + '</span> ';
  }

  function runOptimizer() {
    var ms = optModels(), o = S.opt;
    var tc = parseFloat(o.clg), th = parseFloat(o.htg);
    if (!(tc > 0)) tc = NaN;
    if (!(th > 0)) th = NaN;
    if (!ms || (isNaN(tc) && isNaN(th))) return;
    var sc0 = S.sc, gfa = sc0.gfa_m2, cf = sc0.cooling_sizing_factor, hf = sc0.heating_sizing_factor;
    var names = ['clg_db_' + S.coolPct + '|total_w_m2', 'clg_dp_' + S.coolPct + '|total_w_m2', 'htg_' + S.heatPct + '|total_w_m2'];
    var levers = optLevers().filter(function (l) { return l.on && l.hi > l.lo; });
    ms.forEach(function (x) { x.levers = levers.filter(function (l) { return l.use === null || l.use === x.i; }); });
    var memo = ms.map(function () { return {}; });
    // Each use with the levers that apply to it, weighted by share and added
    // per design day; cooling is the larger of the two cooling days.
    function evaluate(vals) {
      var c0 = 0, c1 = 0, h = 0;
      ms.forEach(function (x, j) {
        // Most points move one use's inputs only: the other uses reuse their
        // prediction for the same values (memo per use).
        var mine = x.levers.map(function (l) { var v = vals[l.key]; return v === undefined ? l.v0 : v; }), id = mine.join(',');
        var p = memo[j][id];
        if (!p) {
          var sc = x.sc;
          x.levers.forEach(function (l, n) { if (mine[n] !== l.v0) sc = sweepScenario(sc, l.def, l.real, mine[n]); });
          p = memo[j][id] = C.predictSome(x.m, ms(sc), names);
        }
        c0 += x.share * p[names[0]]; c1 += x.share * p[names[1]]; h += x.share * p[names[2]];
      });
      return {clg: Math.max(c0, c1) * gfa * cf, htg: h * gfa * hf};
    }
    var r = C.optimize(levers, evaluate, {clg: isNaN(tc) ? null : tc / 100, htg: isNaN(th) ? null : th / 100});
    var failed = ms.filter(function (x) { return C.failedTest(x.m, x.type, ms(x.sc)); }).map(function (x) { return x.type; });
    o.result = {hash: optHash(), r: r, levers: levers, failed: failed.length ? failed : null};
  }

  function optimizerCard(g) {
    var ms = optModels(), o = S.opt;
    var h = '<section class="card r-card goal-card" id="planner"><div class="gc-grid"><div class="gc-a"><h2>Set a goal</h2>' +
      '<p class="sub">Say how much smaller you want the equipment; the tool searches the trained model for a plan of design changes that gets there.</p></div>';
    if (!ms) return h + '<div class="gc-b"><p class="sub">' + (S.mix ? (mixEmpty() ? 'Add the uses above first.' : 'Needs a trained model for every use at this location (loading, or not trained).') :
      'Needs a trained model for this building type and location.') + '</p></div></div></section>';
    h += '<div class="gc-b"><label class="goal cool"><span>' + SNOW + 'Cooling smaller by</span><span class="goal-in"><input id="f-opt-clg" type="number" min="0" max="90" step="1" value="' +
      esc(o.clg) + '" inputmode="numeric"> %</span></label><label class="goal heat"><span>' + FLAME + 'Heating smaller by</span><span class="goal-in"><input id="f-opt-htg" type="number" min="0" max="90" step="1" value="' +
      esc(o.htg) + '" inputmode="numeric"> %</span></label><button class="btn secondary" type="button" id="b-opt">' + (o.result ? 'Update plan' : 'Find a plan') + '</button>' +
      '<p class="sub">0 or blank: no goal for that load.</p></div>';
    var levers = optLevers();
    var eng = '<details class="tech" id="opt-levers"' + (o.showLevers ? ' open' : '') + '><summary>For engineers: levers and ranges (' +
      levers.filter(function (l) { return l.on; }).length + ' of ' + levers.length + ' allowed)</summary>' +
      '<div class="scroll-x"><table class="t"><thead><tr><th>Allow</th><th>Lever</th><th>Now</th><th>Lowest</th><th>Highest</th><th>Cost per unit ($, optional)</th></tr></thead><tbody>';
    levers.forEach(function (l) {
      var ln = levLabel(l), rk = l.real;
      eng += '<tr><td><input type="checkbox" data-opt-on="' + esc(l.key) + '"' + (l.on ? ' checked' : '') + ' aria-label="Allow ' + esc(ln) + '"></td><td>' + esc(ln) + '</td>' +
        '<td class="num">' + sweepValue(rk, l.v0) + '</td>' +
        '<td><input class="opt-num" type="number" step="' + leverStep(rk) + '" data-opt-lo="' + esc(l.key) + '" value="' + esc(leverDisp(rk, l.lo)) + '" aria-label="Lowest ' + esc(ln) + '" title="Trained range starts at ' + esc(leverDisp(rk, l.trainedLo)) + '"></td>' +
        '<td><input class="opt-num" type="number" step="' + leverStep(rk) + '" data-opt-hi="' + esc(l.key) + '" value="' + esc(leverDisp(rk, l.hi)) + '" aria-label="Highest ' + esc(ln) + '" title="Trained range ends at ' + esc(leverDisp(rk, l.trainedHi)) + '"></td>' +
        '<td><input class="opt-num" type="number" min="0" step="any" data-opt-cost="' + esc(l.key) + '" value="' + esc(leverCostDisp(rk, (o.levers[l.key] || {}).cost)) + '" aria-label="Cost per unit for ' + esc(ln) + '"></td></tr>';
    });
    eng += '</tbody></table></div><p class="sub">Equipment power and occupant density start switched off (they follow ' +
      'the client\'s use, not the design). Outdoor air starts at the code rate as its lowest value, and window-to-wall ratio at ' + fmt(OPT_WWR_MIN * 100, 0) + '% (a design choice for daylight and views, not a code value; lower it here if the project allows). Values are in the selected units (WWR and heat recovery as fractions). ' +
      'Cost is your $ for the whole building per unit change of that input; used only for the lowest-cost plan. "Smallest overall change" counts each move as the share ' +
      'it uses of that input\'s room, from its current value to the end of its range.</p>';
    var res = o.result, key = optHash();
    if (!res) return h + '</div>' + eng + '</details></section>';
    if (res.hash !== key) {
      // The plan itself changed the answers (Apply plan / Check in EnergyPlus): say so, not "out of date".
      var ap = o.applied && o.applied.hash === key ? o.applied : null;
      if (ap) {
        var epNow = S.mix ? S.mix.uses.every(function (u, i) { var e = S.mixEp[u.type]; return e && e.hash === scenarioHash(useScenario(i)); })
          : S.ep && S.ep.hash === scenarioHash(S.sc);
        return h + '<div class="gc-c"><span class="pstat ok">✓ Plan applied to your answers</span><p class="sub">' +
          (S.running ? 'EnergyPlus is running; the results above update when it finishes.' :
            epNow ? 'The results above are a full EnergyPlus simulation of your answers with this plan.' :
            'The results above include these changes. Select Run full simulation at the top to check them in EnergyPlus.') +
          ' To look for a different plan, change a goal and select Update plan.</p></div><div class="gc-d">' + ap.list + '</div></div>' + eng + '</details></section>';
      }
      return h + '<div class="gc-c"><span class="pstat no">Your answers changed since this plan. Select Update plan.</span></div></div>' + eng + '</details></section>';
    }
    var r = res.r, b = r.baseline, wantC = r.goal.clg != null, wantH = r.goal.htg != null;
    if (res.failed) h += '<div class="note warn gc-full">The trained model for ' + (S.mix ? res.failed.map(shortLabel).join(', ') : 'this type') +
      ' at this location missed the accuracy limit, so this plan is indicative. Check it in EnergyPlus.</div>';
    var LV = {};
    res.levers.forEach(function (l) { LV[l.key] = l; });
    var plans = r.feasible ? [['fewest', 'Fewest changes', r.fewest], ['smallest', 'Smallest overall change', r.smallest], ['cheapest', 'Lowest cost', r.cheapest]]
      .filter(function (x) { return x[2]; }) : [['best', 'Best possible', r.bestAchievable]];
    // Plans that come out identical are shown as one option, with both names.
    var PLAN_WHAT = {fewest: 'changes as few inputs as possible', smallest: 'moves the inputs as little as possible in total (each move counted as the share of its range it uses), even if that means changing more of them',
      cheapest: 'costs least, using the costs you enter under levers and ranges'};
    var merged = [];
    plans.forEach(function (x) {
      var sig = JSON.stringify(r.describe(x[2]).values), same = merged.filter(function (y) { return y.sig === sig; })[0];
      if (same) { same.ids.push(x[0]); same.names.push(x[1]); } else merged.push({sig: sig, ids: [x[0]], names: [x[1]], pt: x[2]});
    });
    plans = merged.map(function (y) { return [y.ids[0], y.names.length > 1 ? y.names[0] + ' = ' + y.names.slice(1).join(' = ').toLowerCase() : y.names[0], y.pt, y.ids, y.names]; });
    var pick = plans.filter(function (x) { return x[3].indexOf(S.planPick) >= 0; })[0] || plans[0];
    var planNote = '';
    if (r.feasible) {
      var nCh = function (x) { var dx = r.describe(x[2]), n = dx.moved.length; return n + ' change' + (n === 1 ? '' : 's') + ', total move ' + fmt(dx.change, 2); };
      planNote = '<p class="sub plan-what">' + (pick[3].length > 1 ?
        '<b>' + esc(pick[4].join(' and ')) + '</b> give the same plan here (' + nCh(pick) + '): no plan with as few changes moves the inputs less.' :
        '<b>' + esc(pick[1]) + '</b>: the plan that ' + PLAN_WHAT[pick[0]] + '.') +
        (plans.length > 1 ? ' ' + plans.map(function (x) { return esc(x[1]) + ': ' + nCh(x); }).join(' · ') + '. Total move adds up the share of its range each input uses.' : '') +
        (!r.cheapest ? ' Add costs under levers and ranges to also get a lowest-cost plan.' : '') + '</p>';
    }
    var d = r.describe(pick[2]);
    o.picks = o.picks || {}; o.picks[pick[1]] = d.values;
    var gotC = (b.clg - d.result.clg) / b.clg * 100, gotH = (b.htg - d.result.htg) / b.htg * 100;
    var okC = !wantC || gotC >= (b.clg - r.goal.clg) / b.clg * 100 - 0.05, okH = !wantH || gotH >= (b.htg - r.goal.htg) / b.htg * 100 - 0.05;
    var status = okC && okH ? (wantC && wantH ? 'Plan reaches both goals' : wantC ? 'Plan reaches the cooling goal' : 'Plan reaches the heating goal') +
      ' (cooling −' + fmt(gotC, 1) + '%, heating ' + (gotH >= 0 ? '−' : '+') + fmt(Math.abs(gotH), 1) + '%)'
      : 'Best possible: cooling −' + fmt(gotC, 1) + '%, heating ' + (gotH >= 0 ? '−' : '+') + fmt(Math.abs(gotH), 1) + '%';
    o.lastList = null;
    var list = '<ul class="checklist">' + d.moved.map(function (mv) {
      var l = LV[mv.key];
      return '<li><span class="tick" aria-hidden="true">✓</span><div><b>' + levTag(l) + plainAction(l.real, mv.to, !wantC, l.sc, l.def) + '</b><span class="rk-hint">' +
        esc(levLabel(l)) + ': ' + sweepValue(l.real, mv.from) + ' → ' + sweepValue(l.real, mv.to) + '</span></div>' +
        '<span class="eff cool" title="Cooling">' + SNOW + 'C ' + (mv.saves.clg >= 0 ? '−' : '+') + fmt(Math.abs(mv.saves.clg / b.clg * 100), 1) + '%</span>' +
        '<span class="eff heat" title="Heating">' + FLAME + 'H ' + (mv.saves.htg >= 0 ? '−' : '+') + fmt(Math.abs(mv.saves.htg / b.htg * 100), 1) + '%</span></li>';
    }).join('') + '</ul>';
    o.lastList = list;
    h += '<div class="gc-c"><span class="pstat ' + (okC && okH ? 'ok' : 'no') + '">' + esc(status) + '</span>' +
      (plans.length > 1 ? seg('planPick', plans.map(function (x) { return [x[0], x[1]]; }), pick[0]) : '') + planNote +
      '<div class="actions"><button class="btn" type="button" data-opt-apply="' + esc(pick[1]) + '">Apply plan (' + d.moved.length + ' change' + (d.moved.length === 1 ? '' : 's') + ')</button></div>' +
      '</div><div class="gc-d">' + list + '</div></div>';
    // For engineers: the best result with 1, 2, 3 … changes.
    var prevPc = null, met = false, byH = !wantC;
    eng += '<h3>How far you can get by changing 1, 2, 3 … things</h3><ol class="opt-count">';
    r.byCount.forEach(function (c) {
      var dd = r.describe(c.pt), pcC = (b.clg - dd.result.clg) / b.clg * 100, pcH = (b.htg - dd.result.htg) / b.htg * 100, pc = byH ? pcH : pcC;
      if (met) return;
      if (prevPc != null && pc < prevPc + 0.5 && c.pt.s > 0) return;
      met = c.pt.s <= 0; prevPc = pc;
      eng += '<li><div class="oc-n">' + c.levers + ' change' + (c.levers > 1 ? 's' : '') + '</div><div class="oc-what">' +
        dd.moved.map(function (mv) { var l = LV[mv.key]; return esc(levLabel(l)) + ' ' + sweepValue(l.real, mv.from) + ' → ' + sweepValue(l.real, mv.to); }).join('; ') +
        '</div><div class="oc-res num">' + (byH ? 'Heating −' + fmt(pcH, 1) + '%' : 'Cooling −' + fmt(pcC, 1) + '%') +
        (c.pt.s <= 0 ? ' · meets goal' : '') + '</div></li>';
    });
    eng += '</ol>';
    return h + eng + '</details></section>';
  }

  // Display a swept input value in everyday units.
  function sweepValue(key, v) {
    if (key === 'wwr') return fmt(v * 100, 0) + '%';
    if (key === 'erv_sensible_eff' || key === 'erv_latent_eff') return fmt(v * 100, 0) + '%';
    if (key === 'overhang_pf') return fmt(v, 2);
    if (key === 'oa_multiplier') return fmt(v, 2) + '× code rate';
    if (key === 'oa_ach') return fmt(v, 1) + ' ACH';
    if (key === 'infiltration_ach') return facadeText(S.sc, v);
    if (key === 'lpd_w_m2' || key === 'epd_w_m2') return isIP() ? fmt(toIP('W/m2', v), 2) + ' W/ft²' : fmt(v, 1) + ' W/m²';
    if (key === 't_cool_c' || key === 't_heat_c') return temp(v, 1);
    if (key === 'm2_per_person') return isIP() ? fmt(toIP('m2/person', v), 0) + ' ft²/person' : fmt(v, 1) + ' m²/person';
    if (key === 'n_floors') return fmt(v, 0) + ' floors';
    if (key === 'north_axis_deg') return fmt(v, 0) + '°';
    if (key === 'wall_u' || key === 'roof_u' || key === 'win_u') return isIP() ? 'U-' + fmt(toIP('W/m2-K', v), 3) : 'U-' + fmt(v, 2);
    return fmt(v, 2);
  }

  function sweepNow(key) {
    var sc = S.sc, def = S.defaults;
    if (key === 'oa_multiplier') {
      if (def.oa_per_person_ls > 0) return sweepValue(key, sc.oa_per_person_ls / def.oa_per_person_ls);
      if (def.oa_per_area_ls_m2 > 0) return sweepValue(key, sc.oa_per_area_ls_m2 / def.oa_per_area_ls_m2);
      return null;
    }
    return sc[key] === undefined || sc[key] === null ? null : sweepValue(key, sc[key]);
  }

  // ── Summary: plant cost ─────────────────────────────────────────────────
  // ── Summary: annual energy and carbon ───────────────────────────────────
  var KWH_PER_THERM = 29.3071;          // 100,000 Btu
  var KBTU_PER_KWH = 3.412142;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Monthly end uses from an annual run, converted with the user's factors.
  // Anything the user hasn't entered stays null and is shown as missing.
  function annualFigures(a) {
    var E = S.energy, num = function (v) { v = parseFloat(v); return isNaN(v) || v <= 0 ? null : v; };
    var cop = num(E.cop), eff = num(E.heatEff), sfp = num(E.sfp), efE = num(E.efElec), efG = num(E.efGas);
    var m = MONTHS.map(function (_, i) {
      var fan = sfp != null ? sfp * a.supply_air_m3s[i] * a.hours[i] : null;     // W per L/s x m3/s x h = kWh
      var heatElec = E.heatSource === 'electric' ? a.heating_kwh[i] : (E.heatSource === 'heatpump' && eff ? a.heating_kwh[i] / eff : null);
      var gas = E.heatSource === 'gas' && eff ? a.heating_kwh[i] / eff : 0;
      return {cooling_th: a.cooling_kwh[i], heating_th: a.heating_kwh[i], lighting: a.lighting_kwh[i], equipment: a.equipment_kwh[i],
        fan: fan, cooling_el: cop ? a.cooling_kwh[i] / cop : null, heating_el: E.heatSource === 'gas' ? 0 : heatElec,
        gas_kwh: E.heatSource === 'gas' ? (eff ? gas : null) : 0};
    });
    function sum(k) {
      var t = 0;
      for (var i = 0; i < 12; i++) { if (m[i][k] == null) return null; t += m[i][k]; }
      return t;
    }
    var t = {cooling_th: sum('cooling_th'), heating_th: sum('heating_th'), lighting: sum('lighting'), equipment: sum('equipment'),
      fan: sum('fan'), cooling_el: sum('cooling_el'), heating_el: sum('heating_el'), gas_kwh: sum('gas_kwh')};
    var parts = [t.cooling_el, t.heating_el, t.lighting, t.equipment, t.fan];
    t.elec = parts.some(function (v) { return v == null; }) ? null : parts.reduce(function (x, y) { return x + y; }, 0);
    t.therms = t.gas_kwh == null ? null : t.gas_kwh / KWH_PER_THERM;
    t.co2 = (t.elec == null || efE == null || (t.therms > 0 && efG == null)) ? null : t.elec * efE + (t.therms || 0) * (efG || 0);
    t.missing = [];
    if (cop == null) t.missing.push('cooling COP');
    if (E.heatSource !== 'electric' && eff == null) t.missing.push(E.heatSource === 'gas' ? 'boiler efficiency' : 'heat pump COP');
    if (sfp == null) t.missing.push('fan power');
    if (efE == null) t.missing.push('electricity carbon factor');
    if (E.heatSource === 'gas' && efG == null) t.missing.push('gas carbon factor');
    return {months: m, total: t};
  }

  function stackedBars(months, series, unit) {
    var W = 640, H = 230, left = 52, right = 12, top = 16, bottom = 40;
    var totals = months.map(function (mo) { return series.reduce(function (s0, sr) { return s0 + Math.max(0, mo[sr.key] || 0); }, 0); });
    var mx = Math.max.apply(null, totals.concat([1e-9]));
    var step = Math.pow(10, Math.floor(Math.log(mx) / Math.LN10)), tick = step, nice = [1, 2, 2.5, 5, 10];
    for (var i = 0; i < nice.length; i++) { tick = nice[i] * step; if (mx * 1.08 / tick <= 5) break; }
    var yMax = Math.ceil(mx * 1.08 / tick) * tick, Y = function (v) { return top + (1 - v / yMax) * (H - top - bottom); };
    var bw = (W - left - right) / 12, out = '';
    for (var tt = 0; tt <= yMax + 1e-9; tt += tick) {
      out += '<line x1="' + left + '" x2="' + (W - right) + '" y1="' + Y(tt) + '" y2="' + Y(tt) + '" class="grid"/>' +
        '<text x="' + (left - 6) + '" y="' + (Y(tt) + 3.5) + '" text-anchor="end">' + fmt(tt / 1000, tt % 1000 ? 1 : 0) + '</text>';
    }
    months.forEach(function (mo, mi) {
      var y0 = Y(0), x = left + mi * bw + bw * 0.18;
      series.forEach(function (sr) {
        var v = Math.max(0, mo[sr.key] || 0), hgt = Y(0) - Y(v);
        if (hgt <= 0) return;
        out += '<rect x="' + x + '" y="' + (y0 - hgt) + '" width="' + bw * 0.64 + '" height="' + hgt + '" fill="' + sr.color + '"><title>' +
          esc(MONTHS[mi] + ' · ' + sr.label + ': ' + fmt(v, 0) + ' kWh') + '</title></rect>';
        y0 -= hgt;
      });
      out += '<text x="' + (x + bw * 0.32) + '" y="' + (H - bottom + 14) + '" text-anchor="middle">' + MONTHS[mi] + '</text>';
    });
    out += '<line x1="' + left + '" x2="' + (W - right) + '" y1="' + Y(0) + '" y2="' + Y(0) + '" class="axis"/>';
    var legend = '<div class="legend">' + series.map(function (sr) {
      return '<span><i style="background:' + sr.color + '"></i>' + esc(sr.label) + '</span>';
    }).join('') + '</div>';
    return '<div class="chart bars"><svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Monthly energy by end use">' +
      '<text x="' + left + '" y="10" class="title">' + esc(unit) + '</text>' + out + '</svg></div>' + legend;
  }

  function annualCard() {
    var engineOn = S.engine && S.engine.available, hash = scenarioHash(S.sc);
    var h = '<div class="card"><div class="card-head"><div><h2>Annual energy and carbon</h2><p class="sub">A full-year EnergyPlus run on ' +
      'the station\'s typical-year (TMY3) weather: heating, cooling, fans, lighting and equipment. Not included: hot water, ' +
      'elevators, process loads.</p></div></div>';
    var run = S.annual && S.annual.hash === hash ? S.annual.run : null;
    if (!run) {
      if (S.annual) h += '<div class="note info">Inputs have changed since the last annual run.</div>';
      if (S.annualError) h += '<div class="note bad">' + esc(S.annualError) + '</div>';
      h += '<div class="actions"><button class="btn primary" type="button" id="b-annual"' + (engineOn && !S.annualRunning ? '' : ' disabled') + '>' +
        (S.annualRunning ? esc(S.engineMsg || 'Running a full year in EnergyPlus…') : 'Run annual energy') + '</button></div>' +
        '<p class="sub" style="margin-top:8px">' + (engineOn ? 'Runs EnergyPlus in this browser; a full year takes a few minutes.' :
          esc((S.engine && S.engine.reason) || 'EnergyPlus cannot run in this browser.')) + '</p></div>';
      return h;
    }
    var f = annualFigures(run.annual), t = f.total, ft2 = S.sc.gfa_m2 * C.FT2_PER_M2;
    var site = (t.elec != null && t.gas_kwh != null) ? (t.elec + t.gas_kwh) * KBTU_PER_KWH / ft2 : null;
    h += '<div class="kpis">' +
      '<div class="kpi"><div class="kpi-label">Electricity</div><div class="kpi-value">' + (t.elec != null ? fmt(t.elec / 1000, 0) : '–') + '<span class="kpi-unit">MWh/yr</span></div>' +
        '<div class="kpi-sec">' + (t.elec != null ? (isIP() ? fmt(t.elec / ft2, 1) + ' kWh/ft²' : fmt(t.elec / S.sc.gfa_m2, 0) + ' kWh/m²') : 'needs ' + esc(t.missing.filter(function (x) { return x.indexOf('carbon') < 0; }).join(', '))) + '</div></div>' +
      (S.energy.heatSource === 'gas' ? '<div class="kpi"><div class="kpi-label">Gas</div><div class="kpi-value">' +
        (t.therms != null ? (isIP() ? fmt(t.therms, 0) : fmt(t.gas_kwh / 1000, 0)) : '–') +
        '<span class="kpi-unit">' + (isIP() ? 'therms/yr' : 'MWh/yr') + '</span></div><div class="kpi-sec">' +
        (t.therms != null ? (isIP() ? fmt(t.gas_kwh / 1000, 0) + ' MWh' : fmt(t.therms, 0) + ' therms') : 'needs boiler efficiency') + '</div></div>' : '') +
      '<div class="kpi"><div class="kpi-label">Site EUI</div><div class="kpi-value">' +
        (site != null ? (isIP() ? fmt(site, 1) : fmt(site / KBTU_PER_KWH * C.FT2_PER_M2, 0)) : '–') + '<span class="kpi-unit">' + (isIP() ? 'kBtu/ft²·yr' : 'kWh/m²·yr') + '</span></div>' +
        '<div class="kpi-sec">' + (site != null ? (isIP() ? fmt(site / KBTU_PER_KWH * C.FT2_PER_M2, 0) + ' kWh/m²·yr' : fmt(site, 1) + ' kBtu/ft²·yr') : '') + '</div></div>' +
      '<div class="kpi"><div class="kpi-label">Operational carbon</div><div class="kpi-value">' + (t.co2 != null ? fmt(t.co2 / 1000, 0) : '–') + '<span class="kpi-unit">t CO₂e/yr</span></div>' +
        '<div class="kpi-sec">' + (t.co2 != null ? (isIP() ? fmt(t.co2 / ft2, 2) + ' kg/ft²' : fmt(t.co2 / S.sc.gfa_m2, 1) + ' kg/m²') : 'needs ' + esc(t.missing.join(', '))) + '</div></div></div>';
    var siteSeries = t.elec != null && t.gas_kwh != null;
    var series = siteSeries ? [
      {key: 'heating_el', label: 'Heating (electric)', color: 'var(--heat)'}, {key: 'gas_kwh', label: 'Heating (gas)', color: 'var(--heat-2)'},
      {key: 'cooling_el', label: 'Cooling', color: 'var(--cool)'}, {key: 'fan', label: 'Fans', color: 'var(--ink-4)'},
      {key: 'lighting', label: 'Lighting', color: 'var(--warn)'}, {key: 'equipment', label: 'Equipment', color: 'var(--good)'}] : [
      {key: 'heating_th', label: 'Heating delivered', color: 'var(--heat)'}, {key: 'cooling_th', label: 'Cooling delivered', color: 'var(--cool)'},
      {key: 'lighting', label: 'Lighting', color: 'var(--warn)'}, {key: 'equipment', label: 'Equipment', color: 'var(--good)'}];
    h += '<h3>Monthly ' + (siteSeries ? 'site energy' : 'loads and electricity (enter your efficiencies to convert to site energy)') + '</h3>' +
      stackedBars(f.months, series, 'MWh');
    var rows = [['Cooling delivered (coil)', t.cooling_th, t.cooling_el, 'electricity'],
      ['Heating delivered (coil)', t.heating_th, S.energy.heatSource === 'gas' ? t.gas_kwh : t.heating_el, S.energy.heatSource === 'gas' ? 'gas' : 'electricity'],
      ['Fans', null, t.fan, 'electricity'], ['Lighting', null, t.lighting, 'electricity'], ['Equipment', null, t.equipment, 'electricity']];
    h += '<div class="scroll-x" style="margin-top:10px"><table class="t"><thead><tr><th>End use</th><th>Load (MWh)</th><th>Site energy (MWh)</th><th>Fuel</th></tr></thead><tbody>' +
      rows.map(function (r) {
        return '<tr><td>' + r[0] + '</td><td class="num">' + (r[1] != null ? fmt(r[1] / 1000, 1) : '') + '</td><td class="num">' +
          (r[2] != null ? fmt(r[2] / 1000, 1) : '–') + '</td><td>' + r[3] + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    h += '<p class="sub" style="margin:8px 0 0">' + esc(run.station.weather_file) + ' · ' + fmt(S.sc.occ_days_per_week, 0) + ' occupied days a week · ' +
      fmt(run.engine.run_seconds, 0) + ' s. No economizer is modelled, so cooling in mild weather is an upper bound. Fan energy follows the airflow ' +
      'the loads need (a variable-volume fan); a constant-volume fan uses more. ' +
      'Typical-year weather, not a forecast for a specific year.</p>' +
      '<div class="actions"><button class="btn" type="button" id="b-annual">Run again</button></div></div>';
    return h;
  }

  function runAnnual() {
    S.annualRunning = true; S.annualError = null; render();
    var sc = JSON.parse(JSON.stringify(S.sc)), hash = scenarioHash(sc), body = engineInput(sc);
    body.annual = true;
    engineRun(body)
      .then(function (run) {
        S.annualRunning = false;
        if (!run.ok) S.annualError = 'Annual run failed: ' + (run.error || 'unknown error');
        else { delete run.idf; S.annual = {hash: hash, run: run}; }
        render();
      })
      .catch(function (e) { S.annualRunning = false; S.annualError = 'EnergyPlus could not start in this browser: ' + e.message; render(); });
  }

  // ── Detailed data ───────────────────────────────────────────────────────
  function detailKpis(g, b) {
    var ft2 = g.gfa * C.FT2_PER_M2, cfm = g.supply != null ? g.supply * C.CFM_PER_M3S : null, h = '<div class="kpis">';
    if (g.clgSens != null && g.clgLat != null) {
      h += '<div class="kpi"><div class="kpi-label">Sensible / latent</div><div class="kpi-value">' + fmt(g.clgSens / g.clg, 2) + '<span class="kpi-unit">SHR</span></div>' +
        '<div class="kpi-sec">' + fmt(g.clgSens / 1000, 0) + ' kW sensible · ' + fmt(g.clgLat / 1000, 0) + ' kW latent</div></div>';
    }
    if (cfm != null) {
      var air = function (m3s) { return isIP() ? m3s * C.CFM_PER_M3S : m3s * 1000; }, au = isIP() ? 'cfm' : 'L/s';
      h += '<div class="kpi"><div class="kpi-label">Supply air at cooling peak</div><div class="kpi-value">' + fmt(air(g.supply), 0) + '<span class="kpi-unit">' + au + '</span></div>' +
        '<div class="kpi-sec">' + (isIP() ? fmt(cfm / ft2, 2) + ' cfm/ft² · ' + fmt(g.supply * 1000, 0) + ' L/s' : fmt(g.supply * 1000 / g.gfa, 2) + ' L/s·m² · ' + fmt(cfm, 0) + ' cfm') + '</div>' +
        deltaHtml(air(g.supply), b && b.supply != null ? air(b.supply) : null, function (v) { return fmt(v, 0) + ' ' + au; }) + '</div>';
    }
    if (g.clgOA != null && g.clgRaw) {
      // EnergyPlus reports the outdoor-air load before heat recovery; the
      // recovered part is already netted out of the coil total.
      var net = g.clgHR != null ? g.clgOA - g.clgHR : null;
      h += '<div class="kpi"><div class="kpi-label">Ventilation air load</div><div class="kpi-value">' +
        fmt((net != null ? net : g.clgOA) / 1000, 0) + '<span class="kpi-unit">kW' + (net != null ? ' net' : ' before recovery') + '</span></div>' +
        '<div class="kpi-sec">' + fmt(g.clgOA / 1000, 0) + ' kW before heat recovery' +
        (g.clgHR != null ? ' · ' + fmt(g.clgHR / 1000, 0) + ' kW recovered' : '') + '</div></div>';
    }
    return h + '</div>';
  }

  function compareTable(g, b) {
    function row(label, cur, base, conv, d) {
      var c = cur == null ? null : conv(cur), bb = base == null ? null : conv(base);
      var dd = (c != null && bb != null) ? c - bb : null;
      return '<tr><td>' + label + '</td><td class="num">' + (b ? fmt(bb, d) : '') + '</td><td class="num">' + fmt(c, d) + '</td>' +
        '<td class="num">' + (b && dd != null ? (dd > 0 ? '+' : '') + fmt(dd, d) : '') + '</td></tr>';
    }
    var kw = function (w) { return w / 1000; }, cfm = function (m) { return isIP() ? m * C.CFM_PER_M3S : m * 1000; };
    var h = '<div class="scroll-x" style="margin-top:14px"><table class="t"><thead><tr><th>Metric</th><th>' + (b ? 'Baseline' : '') +
      '</th><th>Current</th><th>' + (b ? 'Δ' : '') + '</th></tr></thead><tbody>';
    h += row('Cooling, block (' + uC() + ')', g.clg, b && b.clg, capC, 1);
    h += row('Cooling, sensible (kW)', g.clgSens, b && b.clgSens, kw, 1);
    h += row('Cooling, latent (kW)', g.clgLat, b && b.clgLat, kw, 1);
    h += row('Ventilation load before heat recovery (kW)', g.clgOA, b && b.clgOA, kw, 1);
    h += row('Recovered by heat recovery (kW)', g.clgHR, b && b.clgHR, kw, 1);
    h += row('Cooling, sum of zone peaks (' + uC() + ')', g.clgSop, b && b.clgSop, capC, 1);
    h += row('Supply air at cooling peak (' + (isIP() ? 'cfm' : 'L/s') + ')', g.supply, b && b.supply, cfm, 0);
    h += row('Heating, block (' + uH() + ')', g.htg, b && b.htg, capH, 0);
    h += row('Heating, sum of zone peaks (' + uH() + ')', g.htgSop, b && b.htgSop, capH, 0);
    return h + '</tbody></table></div>';
  }

  function designConditionsCard() {
    var st = stationById(S.station), dd = st.design_days;
    if (st.global && !dd) {
      loadGlobalDD(st.id);
      return '<div class="card"><h2>Design conditions · ' + esc(st.label) + '</h2><p class="sub">' +
        (GDD_LOADING[st.id] === 'error' ? 'The design-day file for this location could not be loaded.' : 'Loading the design days…') + '</p></div>';
    }
    function row(key, sel) {
      var r = dd[key];
      if (!r) return '';
      var hum = r.mcwb_c != null ? r.mcwb_c : r.dp_c;
      return '<tr' + (sel ? ' class="sel"' : '') + '><td>' + DD_LABEL[key] + '</td>' +
        '<td class="num">' + temp(r.db_c, 1) + '</td>' +
        '<td class="num">' + (hum == null ? '–' : temp(hum, 1)) + '</td>' +
        '<td class="num">' + (r.db_range_c ? fmt(r.db_range_c, 1) + ' K' : '–') + '</td>' +
        '<td class="num">' + r.month + '/' + r.day + '</td></tr>';
    }
    var h = '<div class="card"><h2>Design conditions · ' + esc(st.label) + '</h2><p class="sub">' + esc(st.design_source || '') +
      ', from the DOE EnergyPlus weather file <code>' + esc(st.file) + '.ddy</code>. Lat ' + fmt(st.lat, 2) + ', elev ' + fmt(st.elev_m, 0) + ' m.</p>';
    h += '<div class="scroll-x"><table class="t"><thead><tr><th>Condition</th><th>Dry-bulb</th><th>Coincident WB / dew point</th><th>Daily range</th><th>Day</th></tr></thead><tbody>';
    ['htg_99.6', 'htg_99'].forEach(function (k) { h += row(k, k === 'htg_' + S.heatPct); });
    ['clg_db_0.4', 'clg_db_1', 'clg_db_2', 'clg_dp_0.4', 'clg_dp_1', 'clg_dp_2'].forEach(function (k) {
      h += row(k, k === 'clg_db_' + S.coolPct || k === 'clg_dp_' + S.coolPct);
    });
    return h + '</tbody></table></div></div>';
  }

  function profileSvg(profile, color, label) {
    if (!profile || !profile.length) return '';
    var W = 1000, H = 190, P = 34, n = profile.length;
    var mx = Math.max.apply(null, profile.map(function (p) { return p[1]; })) || 1;
    var pts = profile.map(function (p, i) {
      return (P + i / (n - 1) * (W - P - 10)).toFixed(1) + ',' + (H - 22 - p[1] / mx * (H - 40)).toFixed(1);
    }).join(' ');
    var ticks = '';
    for (var hr = 0; hr <= 24; hr += 6) {
      var x = P + hr / 24 * (W - P - 10);
      ticks += '<text x="' + x + '" y="' + (H - 6) + '" text-anchor="middle">' + hr + ':00</text>';
    }
    return '<div class="chart"><svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(label) + '">' +
      '<line x1="' + P + '" y1="' + (H - 22) + '" x2="' + (W - 10) + '" y2="' + (H - 22) + '" stroke="currentColor" stroke-opacity=".2"/>' +
      '<text x="' + P + '" y="12">' + esc(label) + ' · 10-minute values, highest ' + fmt(mx / 1000, 0) + ' kW</text>' +
      '<polyline points="' + pts + '" fill="none" stroke="' + color + '" stroke-width="2"/>' + ticks + '</svg></div>';
  }

  function energyplusCard(result, g) {
    var run = result.run, h = '<div class="card"><div class="card-head"><div><h2>EnergyPlus run detail</h2><p class="sub">' +
      esc(run.engine.version || 'EnergyPlus') + ' · ' + fmt(run.engine.run_seconds, 1) + ' s · ' + esc(run.model.zoning) + ', ' +
      run.model.floors.length + ' modelled floor types · modelled WWR ' + fmt(run.model.wwr_modelled, 3) + '</p></div>' +
      '<div class="actions" style="margin-top:0"><button class="btn" type="button" id="b-dl-idf">Download IDF</button>' +
      '<button class="btn" type="button" id="b-dl-json">Download results JSON</button></div></div>';
    var msgs = run.messages || {};
    if (msgs.severe) h += '<div class="note bad">' + msgs.severe + ' severe EnergyPlus message(s). Review before using: ' + esc((msgs.severe_messages || []).slice(0, 3).join(' | ')) + '</div>';
    h += '<p class="sub">Governing cooling day: <b>' + esc(DD_LABEL[g.cKey] || g.cKey) + '</b>, peak hour ending ' + esc(g.time || '–') +
      ' (outdoor ' + temp(g.oat, 1) + '). Governing heating day: <b>' + esc(DD_LABEL[g.hKey] || g.hKey) + '</b>. ' +
      (msgs.warnings || 0) + ' EnergyPlus warnings.</p>';
    h += '<p class="sub">Peaks are one-hour averages, as hourly design-day load methods report them. Highest single 10-minute value: cooling ' +
      fmt((g.clgTs || 0) / 1000, 0) + ' kW at ' + esc(g.clgTsTime || '–') + ', heating ' + fmt((g.htgTs || 0) / 1000, 0) + ' kW at ' +
      esc(g.htgTsTime || '–') + '. Where these are well above the hourly peak, they are start-up (pull-down) transients: cover them by starting ' +
      'systems earlier or with extra capacity, as a deliberate choice.</p>';
    var c = result.dd[g.cKey], hh = result.dd[g.hKey];
    h += profileSvg(c && c.profile, 'var(--cool)', 'Block cooling, ' + (DD_LABEL[g.cKey] || ''));
    h += profileSvg(hh && hh.profile, 'var(--heat)', 'Block heating, ' + (DD_LABEL[g.hKey] || ''));
    var comp = run.components;
    if (comp && comp.cooling && Object.keys(comp.cooling).length) {
      h += '<h3>EnergyPlus zone component loads, cooling (sum of each zone\'s peak, kW)</h3><div class="scroll-x"><table class="t"><thead><tr><th>Component</th><th>Sensible instant</th><th>Sensible delayed</th><th>Latent</th><th>Total</th></tr></thead><tbody>';
      Object.keys(comp.cooling).sort(function (a, b) { return comp.cooling[b].Total - comp.cooling[a].Total; }).forEach(function (k) {
        var r = comp.cooling[k];
        h += '<tr><td>' + esc(k) + '</td><td class="num">' + fmt(r['Sensible - Instant'] / 1000, 1) + '</td><td class="num">' +
          fmt(r['Sensible - Delayed'] / 1000, 1) + '</td><td class="num">' + fmt(r.Latent / 1000, 1) + '</td><td class="num">' + fmt(r.Total / 1000, 1) + '</td></tr>';
      });
      h += '</tbody></table></div><p class="sub" style="margin-top:6px">From EnergyPlus\'s Zone Component Load Summary. Excludes the outdoor-air load handled by the system.</p>';
    }
    if (run.zone_sizing && run.zone_sizing.length) {
      h += '<h3>Zone sizing (per zone, unscaled)</h3><div class="scroll-x"><table class="t"><thead><tr><th>Zone</th><th>×</th><th>Load</th><th>Design load (' + (isIP() ? 'MBH' : 'kW') + ')</th><th>Airflow (' + (isIP() ? 'cfm' : 'L/s') + ')</th><th>Peak</th><th>Design day</th></tr></thead><tbody>';
      run.zone_sizing.forEach(function (z) {
        h += '<tr><td>' + esc(z.ZoneName) + '</td><td class="num">' + z.scale + '</td><td>' + esc(z.LoadType || '') + '</td><td class="num">' +
          fmt((z.CalcDesLoad || 0) / 1000 * (isIP() ? C.MBH_PER_KW : 1), 1) + '</td><td class="num">' + fmt((z.CalcDesFlow || 0) * (isIP() ? C.CFM_PER_M3S : 1000), 0) + '</td><td>' +
          esc(z.PeakHrMin || '') + '</td><td>' + esc(z.DesDayName || '') + '</td></tr>';
      });
      h += '</tbody></table></div>';
    }
    return h + '</div>';
  }

  function assumptionsCard() {
    var rows = Object.keys(S.verify).filter(function (k) { return S.verify[k] && S.sc[k] === S.defaults[k]; });
    if (!rows.length) return '';
    var h = '<div class="card"><h2>Defaults still awaiting confirmation</h2><p class="sub">These inputs are at their default and the default ' +
      'has not been checked against its cited source. Change or confirm them before using results for sizing.</p>' +
      '<div class="scroll-x"><table class="t"><thead><tr><th>Input</th><th>Value</th><th>Source</th></tr></thead><tbody>';
    rows.forEach(function (k) {
      h += '<tr><td>' + esc(k) + '</td><td class="num">' + esc(S.sc[k]) + '</td><td style="text-align:left">' + esc(S.prov[k]) + '</td></tr>';
    });
    return h + '</tbody></table></div></div>';
  }

  // ── Results page ────────────────────────────────────────────────────────
  function renderResults() { renderView(); }

  function render() { syncInfiltration(); renderStatus(); renderView(); save(); }

  // ── Views (hash routing: #start, #inputs, #results) ─────────────────────
  var VIEWS = ['start', 'workspace', 'compare', 'campus'];
  function currentView() {
    var v = (location.hash || '').replace('#', '');
    if (v === 'inputs' || v === 'results') {            // old deep links
      history.replaceState(null, '', '#workspace'); v = 'workspace';
    }
    if (v === 'start' || VIEWS.indexOf(v) < 0) v = 'workspace';        // the start page became the setup bar
    return v;
  }
  function renderSteps(v) {
    var labels = {start: 'Choose building', inputs: 'Describe it', results: 'Results'}, st = document.getElementById('steps');
    if (!st) return;
    st.innerHTML = '<ol>' + VIEWS.map(function (k, i) {
      var cur = k === v;
      return '<li><a href="#' + k + '"' + (cur ? ' aria-current="step" class="on"' : '') + '><span class="n">' + (i + 1) + '</span>' +
        labels[k] + '</a></li>';
    }).join('') + '</ol>';
  }
  // Replacing a focused field fires its change event, which would re-enter a
  // redraw already under way; the redraw in progress shows the same state.
  function renderView() {
    if (S.inRender) return;
    S.inRender = true;
    try { renderViewNow(); } finally { S.inRender = false; }
  }
  function renderViewNow() {
    var v = currentView(), el = document.getElementById('view');
    renderSteps(v);
    if (v === 'workspace') {
      var pin = document.getElementById('pane-in');
      if (!pin || S.rebuild) {
        var yi = pin ? pin.scrollTop : 0, po = document.getElementById('pane-out'), yo = po ? po.scrollTop : 0;
        el.innerHTML = workspaceView();
        if (pin) { document.getElementById('pane-in').scrollTop = yi; document.getElementById('pane-out').scrollTop = yo; }
        watchPeaks();
      } else if (S.rightOnly) refreshRight();
      else refreshInputs();
      if (!S.dragging) refreshTop();
      S.rebuild = false; S.rightOnly = false;
      cmpButtons(); baseButtons();
    } else if (v === 'compare') {
      el.innerHTML = compareView();
    } else if (v === 'campus') {
      el.innerHTML = campusView();
    }
    el.setAttribute('data-view', v);
    document.body.setAttribute('data-view', v);
  }
  function route() {
    var el = document.getElementById('view');
    el.innerHTML = '';                         // views rebuild their own panels
    S.rebuild = false;
    render();
    var go = null;
    try { go = sessionStorage.getItem('scrollTo'); sessionStorage.removeItem('scrollTo'); } catch (x) { /* no storage */ }
    var t = go && document.getElementById(go);
    if (t) t.scrollIntoView(); else window.scrollTo(0, 0);
  }

  // Building-type presentation: category, one-line description and icon.
  // The archetypes carry none of these, so they live here; a type without an
  // entry still shows (generic icon, "Other").
  var TYPE_UI = {
    office: {cat: 'work', desc: 'Offices, desks and meeting rooms', icon: 'office'},
    retail: {cat: 'work', desc: 'Shops and sales floors', icon: 'retail'},
    school: {cat: 'education', desc: 'Primary and secondary classrooms', icon: 'school'},
    higher_ed: {cat: 'education', desc: 'University teaching buildings', icon: 'college'},
    lab: {cat: 'education', desc: 'Research labs with high fresh-air needs', icon: 'lab'},
    healthcare: {cat: 'healthcare', desc: 'Patient rooms, occupied day and night', icon: 'health'},
    hotel: {cat: 'living', desc: 'Guestroom floors, occupied day and night', icon: 'hotel'},
    sports: {cat: 'venues', desc: 'Gyms and sports halls', icon: 'sports'},
    stadium: {cat: 'venues', desc: 'Enclosed arenas with spectator seating', icon: 'stadium'}
  };
  var TYPE_CATS = [['all', 'All'], ['work', 'Work & commercial'], ['education', 'Education'], ['healthcare', 'Healthcare'],
    ['living', 'Living'], ['venues', 'Sports & venues'], ['other', 'Other']];
  var ICONS = {
    building: '<path d="M6 28V6h14v22M20 12h6v16M10 11h2M14 11h2M10 16h2M14 16h2M10 21h2M14 21h2M3 28h26"/>',
    office: '<path d="M5 28V5h16v23M21 11h6v17M9 10h2M15 10h2M9 15h2M15 15h2M9 20h2M15 20h2M3 28h26M12 28v-4h2v4"/>',
    retail: '<path d="M6 11h20l-2 17H8L6 11zM11 11V8a5 5 0 0 1 10 0v3"/>',
    school: '<path d="M4 14l12-7 12 7M7 13v15h18V13M13 28v-6h6v6M16 12v3"/>',
    college: '<path d="M2 12l14-6 14 6-14 6-14-6zM8 15v7c0 2 4 4 8 4s8-2 8-4v-7M28 12v8"/>',
    lab: '<path d="M12 4h8M13 4v9L6 26a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2l-7-13V4M9 20h14"/>',
    health: '<path d="M5 28V8h22v20M3 28h26M14 12h4v4h4v4h-4v4h-4v-4h-4v-4h4z"/>',
    hotel: '<path d="M3 26V8M3 20h26v6M3 15h8v5M13 15h12a4 4 0 0 1 4 4v1"/>',
    sports: '<circle cx="16" cy="16" r="11"/><path d="M5 16h22M16 5c4 3 4 19 0 22M16 5c-4 3-4 19 0 22"/>',
    stadium: '<path d="M3 13c0-3 6-5 13-5s13 2 13 5v10c0 3-6 5-13 5S3 26 3 23V13zM3 13c0 3 6 5 13 5s13-2 13-5"/>'
  };
  function icon(name, cls) {
    return '<svg class="' + (cls || 'ico') + '" viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round">' + (ICONS[name] || ICONS.building) + '</svg>';
  }
  var SNOW = '<svg class="ico-s" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7M9 4l3 3 3-3M9 20l3-3 3 3"/></svg>';
  var FLAME = '<svg class="ico-s" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 22c4 0 7-3 7-7 0-5-4-7-5-12-3 2-4 5-4 7-1-1-2-2-2-4-2 2-3 5-3 9 0 4 3 7 7 7z"/></svg>';

  // ASHRAE 169 climate zone descriptors: thermal (1-8) and moisture (A/B/C).
  var ZONE_TEMP = {0: 'extremely hot', 1: 'very hot', 2: 'hot', 3: 'warm', 4: 'mixed', 5: 'cool', 6: 'cold', 7: 'very cold', 8: 'subarctic'};
  var ZONE_MOIST = {A: 'humid', B: 'dry', C: 'marine'};
  function climateNote(z) {
    var t = ZONE_TEMP[z.charAt(0)], m = ZONE_MOIST[z.charAt(1)];
    return 'Climate zone ' + z + ': ' + (t || '') + (m ? ', ' + m : '') + ' (ASHRAE 169).';
  }

  function startView() {
    var types = D.archetypes.types, cat = S.typeCat || 'all';
    var keys = Object.keys(types);
    var used = {};
    keys.forEach(function (k) { used[(TYPE_UI[k] || {}).cat || 'other'] = true; });
    var h = '<div class="wrap">';
    h += '<section class="hero"><div class="hero-text"><h1>How much heating and cooling will your building need?</h1>' +
      '<p class="lead">Describe your building and where it is. The tool works out the peak heating and cooling the HVAC equipment must be ' +
      'sized for, and shows what drives it, using EnergyPlus.</p></div>' +
      '<div class="hero-cards"><div class="hc cool">' + SNOW + '<div><b>Cooling</b><span>sized for the hottest summer afternoon</span></div></div>' +
      '<div class="hc heat">' + FLAME + '<div><b>Heating</b><span>sized for the coldest winter night</span></div></div></div></section>';
    h += '<section class="how" id="how" aria-labelledby="how-title"><h2 id="how-title">How it works</h2><ol class="how-steps">' +
      '<li><span class="n">1</span><b>Describe your building.</b><span>Typical values are filled in for the type and location; change only what you know.</span></li>' +
      '<li><span class="n">2</span><b>We test it on extreme days.</b><span>An instant estimate right away, and a full EnergyPlus run in about 4 seconds when you want it.</span></li>' +
      '<li><span class="n">3</span><b>See what drives the size.</b><span>Where the load comes from, and the changes that would shrink the equipment most.</span></li></ol></section>';
    h += '<section class="card start-card" aria-labelledby="gs-title"><h2 id="gs-title">Get started</h2>';
    h += '<fieldset class="q"><legend>What kind of building is it?</legend>';
    h += '<div class="chips" role="group" aria-label="Filter building types">' + TYPE_CATS.filter(function (c) {
      return c[0] === 'all' || used[c[0]];
    }).map(function (c) {
      return '<button type="button" class="chip' + (cat === c[0] ? ' on' : '') + '" aria-pressed="' + (cat === c[0]) + '" data-cat="' + c[0] + '">' + esc(c[1]) + '</button>';
    }).join('') + '</div>';
    h += '<div class="tiles">' + keys.filter(function (k) {
      return cat === 'all' || ((TYPE_UI[k] || {}).cat || 'other') === cat;
    }).map(function (k) {
      var u = TYPE_UI[k] || {}, on = k === S.type;
      return '<button type="button" class="tile' + (on ? ' on' : '') + '" aria-pressed="' + on + '" data-type="' + k + '">' +
        icon(u.icon) + '<span class="t-name">' + esc(types[k].label) + '</span>' +
        (u.desc ? '<span class="t-desc">' + esc(u.desc) + '</span>' : '') + (on ? '<span class="t-check">Selected</span>' : '') + '</button>';
    }).join('') + '</div></fieldset>';
    var st = stationById(S.station);
    h += '<div class="q loc"><label for="f-station">Where is it?</label><div class="loc-row">' + locationField('f-station', S.station) +
      '<p class="climate">' + esc(climateNote(st.climate_zone_stat)) + '</p></div>' +
      '<p class="hint">Any of ' + (LL.rows.length || D.stations.length).toLocaleString('en-US') + ' weather stations worldwide with ASHRAE design data. Typical envelope values follow its climate zone.</p></div>';
    h += '<div class="start-actions"><a class="btn primary big" href="#workspace">Next: Describe your building →</a></div>';
    h += '</section></div>';
    return h;
  }

  // ── Inputs view: one page of plain-language questions ──────────────────
  // One generic renderer, driven by this config. kind 'number' = a value box;
  // otherwise presets (data/presets.js) plus Typical (the archetype default)
  // and Custom. fx: which peak the input moves (cool, heat, both, none).
  var SECTIONS = [
    {id: 'size', title: 'Size & shape', desc: 'How big the building is and how it sits on the site.', qs: [
      {k: 'gfa_m2', label: 'Total floor area', tech: 'Gross floor area', fx: 'both', kind: 'number'},
      {k: 'n_floors', label: 'Number of floors', tech: 'Floors above grade', fx: 'both', kind: 'number'},
      {k: 'aspect_ratio', label: 'Floor plan shape', tech: 'Plan aspect ratio (length ÷ width)', fx: 'both'},
      {k: 'north_axis_deg', label: 'Which way the long sides face', tech: 'Rotation of the long axis from east', fx: 'cool'}]},
    {id: 'envelope', title: 'Walls, roof, floor & windows', desc: 'Which surfaces face outdoors, how well they keep heat in, and how much sun the windows let in.', qs: [
      {k: 'wall_u', label: 'Walls', tech: 'Wall U-factor (assembly)', fx: 'both', adia: ['adiabatic_wall_n', 'adiabatic_wall_e', 'adiabatic_wall_s', 'adiabatic_wall_w']},
      {k: 'roof_u', label: 'Roof', tech: 'Roof U-factor (assembly)', fx: 'both', adia: ['adiabatic_roof']},
      {k: 'slab_f_factor_w_mk', label: 'Ground floor', tech: 'Slab-on-grade F-factor (edge heat loss)', fx: 'heat', kind: 'number', adia: ['adiabatic_floor']},
      {k: 'wwr', label: 'How much of the wall is glass', tech: 'Window-to-wall ratio', fx: 'both', sketch: true},
      {k: 'win_u', label: 'How well the windows keep heat in', tech: 'Window U-factor (assembly)', fx: 'both'},
      {k: 'shgc', label: 'How much sun heat the windows let in', tech: 'Solar heat gain coefficient (SHGC)', fx: 'cool'},
      {k: 'overhang_pf', label: 'Shading over the windows', tech: 'Overhang projection factor', fx: 'cool'}]},
    {id: 'people', title: 'People & equipment', desc: 'Who and what is inside, giving off heat.', qs: [
      {k: 'm2_per_person', label: 'How busy the building is', tech: 'Floor area per person', fx: 'both'},
      {k: 'lpd_w_m2', label: 'Lighting', tech: 'Lighting power density', fx: 'cool'},
      {k: 'epd_w_m2', label: 'Equipment and plug loads', tech: 'Equipment power density', fx: 'cool'}]},
    {id: 'air', title: 'Fresh air', desc: 'Outdoor air brought in on purpose, and air leaking through the envelope.', qs: [
      {k: 'oa_per_person_ls', label: 'Fresh air per person', tech: 'Outdoor air rate per person (ASHRAE 62.1 Rp)', fx: 'both', vent: '6201'},
      {k: 'oa_per_area_ls_m2', label: 'Fresh air per floor area', tech: 'Outdoor air rate per area (ASHRAE 62.1 Ra)', fx: 'both', vent: '6201'},
      {k: 'oa_ach', label: 'Fresh air changes per hour', tech: 'Outdoor air by air changes', fx: 'both', vent: 'ach'},
      {k: 'erv_sensible_eff', label: 'Heat recovery from exhaust air', tech: 'Heat recovery, sensible effectiveness', fx: 'both'},
      {k: 'erv_latent_eff', label: 'Moisture recovery from exhaust air', tech: 'Heat recovery, latent effectiveness', fx: 'cool'},
      {k: 'infiltration_ach', label: 'Airtightness', tech: 'Infiltration per area of exposed facade, in normal operation (not the 75 Pa test rate)', fx: 'both'}]},
    {id: 'schedule', title: 'Schedule & temperatures', desc: 'When the building is used, and how warm or cool it is kept.', qs: [
      {k: 'occ_start_h', label: 'Opens at (hour of day)', tech: 'Occupied from', fx: 'both', kind: 'number'},
      {k: 'occ_hours', label: 'Hours in use per day', tech: 'Occupied hours per day', fx: 'both', kind: 'number'},
      {k: 'occ_days_per_week', label: 'Days in use per week', tech: 'Occupied days per week (annual energy only)', fx: 'none', kind: 'number'},
      {k: 'hvac_start_before_occ_h', label: 'How early the systems switch on', tech: 'Start-up before occupancy (hours)', fx: 'both'},
      {k: 't_heat_c', label: 'Winter inside temperature', tech: 'Heating setpoint (occupied)', fx: 'heat'},
      {k: 't_cool_c', label: 'Summer inside temperature', tech: 'Cooling setpoint (occupied)', fx: 'cool'}]}
  ];
  // Fields not asked as questions: labelled number boxes under Advanced settings.
  var ADVANCED_EXTRA = ['oa_unoccupied_fraction', 'setback_heat_c', 'setup_cool_c'];

  function ventMethod() {
    return (S.defaults.oa_ach || 0) > 0 && !(S.defaults.oa_per_person_ls > 0) && !(S.defaults.oa_per_area_ls_m2 > 0) ? 'ach' : '6201';
  }
  function sectionQs(sec) {
    var m = ventMethod();
    return sec.qs.filter(function (q) { return !q.vent || q.vent === m; });
  }
  function fieldSpec(k) {
    var f = null;
    GROUPS.forEach(function (g) { g.fields.forEach(function (x) { if (x[0] === k) f = x; }); });
    return f || [k, k, '-', 0.01];
  }
  function advancedKeys() {
    var asked = {};
    SECTIONS.forEach(function (sec) { sectionQs(sec).forEach(function (q) { asked[q.k] = true; }); });
    var keys = [];
    GROUPS.forEach(function (g) { g.fields.forEach(function (f) { if (!asked[f[0]]) keys.push(f[0]); }); });
    return keys;
  }
  function changedCount(keys) {
    return keys.filter(function (k) { return isChanged(k, fieldSpec(k)[2]); }).length;
  }
  function statusText(n) { return n ? n + (n === 1 ? ' change' : ' changes') : 'Typical values'; }

  // A value as shown on a preset button.
  function presetValue(k, v) {
    if (v == null) return 'to be confirmed';
    if (k === 'infiltration_ach') return facadeText(S.sc, v);
    if (k === 'wwr' || k === 'erv_sensible_eff' || k === 'erv_latent_eff') return fmt(v * 100, 0) + '%';
    if (k === 'aspect_ratio') return fmt(v, 1) + ' : 1';
    if (k === 'north_axis_deg') return fmt(v, 0) + '°';
    if (k === 'hvac_start_before_occ_h') return fmt(v, 0) + ' h';
    var u = fieldSpec(k)[2], d = UNITS[u] ? toDisp(u, v) : v;
    return fmt(d, UNITS[u] && isIP() ? UNITS[u].dp : (Math.abs(d) < 10 ? 2 : 1)) + (unitLabel(u) ? ' ' + unitLabel(u) : '');
  }
  function presetsFor(k) {
    var P = window.LOADS_PRESETS || {_all: {}, byType: {}}, list = ((P.byType[S.type] || {})[k] || P._all[k] || []).slice();
    var def = S.defaults[k], same = function (a, b) { return a != null && b != null && Math.abs(a - b) < 1e-9; };
    var f = D.fields[k] || {};
    var out = list.map(function (p) {
      var v = p.value;
      if (p.delta != null) v = def != null ? def + p.delta : null;   // Typical plus a step (setpoints, °C)
      if (p.rel != null) {                         // a multiple of Typical, kept inside the input's range
        v = def != null && def !== 0 ? def * p.rel : null;
        if (v != null) {
          if (f.min !== undefined) v = Math.max(f.min, Math.min(f.max, v));
          v = f.int ? Math.round(v) : +v.toPrecision(6);
        }
      }
      if (p.delta != null && v != null) {
        if (f.min !== undefined) v = Math.max(f.min, Math.min(f.max, v));
        v = +v.toPrecision(6);
      }
      return {label: p.label, value: v, rel: p.rel, delta: p.delta, typical: same(v, def), note: p.note};
    });
    if (!out.some(function (p) { return p.typical; }) && (P.noTypical || []).indexOf(k) < 0) out.splice(Math.min(1, out.length), 0, {label: 'Typical', value: def, typical: true});
    return out;
  }
  function fxChips(fx) {
    var h = '';
    if (fx === 'cool' || fx === 'both') h += '<span class="fx cool">' + SNOW + 'Cooling</span>';
    if (fx === 'heat' || fx === 'both') h += '<span class="fx heat">' + FLAME + 'Heating</span>';
    if (fx === 'none') h += '<span class="fx none">Annual energy only</span>';
    return h;
  }
  function wwrSketch() {
    var w = Math.max(0, Math.min(0.95, +S.sc.wwr || 0)), H = 96, band = H * w;
    var h = '<svg class="facade" viewBox="0 0 240 120" role="img" aria-label="Facade with ' + fmt(w * 100, 0) + '% glass">' +
      '<rect x="10" y="12" width="220" height="' + H + '" fill="#EEF1F4" stroke="#15202B" stroke-width="1.5"/>';
    for (var i = 0; i < 6; i++) {
      h += '<rect x="' + (18 + i * 35.5) + '" y="' + (12 + (H - band) / 2) + '" width="29" height="' + band + '" fill="#9DB9DA" stroke="#15202B" stroke-width="1"/>';
    }
    return h + '</svg><span class="facade-cap">' + fmt(w * 100, 0) + '% glass</span>';
  }
  // A number box with its unit as a suffix. Same data-k / data-ip / data-src
  // hooks as fieldHtml, so onInput converts, validates and annotates it.
  function numBox(k, label) {
    if (k === 'infiltration_ach') {
      var qv = achToFacade(S.sc, S.sc.infiltration_ach), dq = qv == null ? '' : isIP() ? +toIP('L/s-m2', qv).toFixed(4) : +qv.toFixed(3);
      return '<div class="numbox"><label class="sr" for="f-inf-facade">' + esc(label) + '</label><span class="nb-in"><input id="f-inf-facade" type="number" min="0" step="' +
        (isIP() ? 0.01 : 0.05) + '" inputmode="decimal" value="' + dq + '"' + (qv == null ? ' disabled' : '') + '><span class="sfx">' + (isIP() ? 'cfm/ft² facade' : 'L/s·m² facade') + '</span></span>' +
        '<span class="ip">= ' + fmt(S.sc.infiltration_ach, 3) + ' air changes per hour for this building</span></div>';
    }
    var spec = fieldSpec(k), unit = spec[2], v = S.sc[k], f = D.fields[k] || {}, st = dispStep(unit, spec[3]);
    var dv = toDisp(unit, v), mn = f.min !== undefined ? toDisp(unit, f.min) : undefined, mx = f.max !== undefined ? toDisp(unit, f.max) : undefined;
    if (mn !== undefined && st > 0) { mn = +(Math.floor(mn / st + 1e-9) * st).toFixed(6); mx = +(Math.ceil(mx / st - 1e-9) * st).toFixed(6); }
    var ul = unitLabel(unit) || (unit === 'h' ? 'h' : unit === 'days' ? 'days' : unit === '1/h' ? 'per hour' : '');
    return '<div class="numbox"><label class="sr" for="f-' + k + '">' + esc(label) + '</label><span class="nb-in"><input id="f-' + k + '" type="number" inputmode="decimal" data-k="' + k + '" step="' + st + '"' +
      (mn !== undefined ? ' min="' + mn + '" max="' + mx + '"' : '') + ' value="' + (dv === null || dv === undefined ? '' : dv) + '">' +
      (ul ? '<span class="sfx">' + esc(ul) + '</span>' : '') + '</span><span class="ip" data-ip="' + k + '">' + otherUnits(unit, v) + '</span>' +
      '<span class="hint" data-src="' + k + '">' + srcHint(k, unit) + '</span></div>';
  }
  function fxIcons(fx) {
    var h = '';
    if (fx === 'cool' || fx === 'both') h += '<span class="fxi cool" role="img" aria-label="Affects cooling" title="Affects cooling">' + SNOW + '</span>';
    if (fx === 'heat' || fx === 'both') h += '<span class="fxi heat" role="img" aria-label="Affects heating" title="Affects heating">' + FLAME + '</span>';
    if (fx === 'none') h += '<span class="fxi none" title="Annual energy only">Yearly energy only</span>';
    return h;
  }
  function questionHtml(q) {
    var k = q.k, spec = fieldSpec(k), unit = spec[2], v = S.sc[k];
    var vb = S.verify[k] ? ' <span class="verify" title="Default not yet checked against its cited source">verify</span>' : '';
    var h = '<div class="qq" id="q-' + k + '"><div class="qq-head"><div class="qq-t"><span class="qq-label" id="ql-' + k + '">' + esc(q.label) + '</span>' +
      '<span class="qq-tech">' + esc(q.tech) + vb + '</span></div><div class="fxs">' + fxIcons(q.fx) + '</div></div>';
    if (q.adia) {
      h += adiaToggles(q);
      // Every surface of this kind is adiabatic: its insulation is not used.
      if (q.adia.every(function (a) { return S.sc[a]; })) return h + '</div>';
    }
    if (q.sketch) h += '<div class="sketch" id="wwr-sketch">' + wwrSketch() + '</div>';
    if (q.kind === 'number') return h + numBox(k, q.label) + '</div>';
    var ps = presetsFor(k), sel = null;
    ps.forEach(function (p) { if (!S.custom[k] && p.value != null && v != null && Math.abs(v - p.value) < 1e-9 && !sel) sel = p; });
    h += '<div class="segq" role="group" aria-labelledby="ql-' + k + '">';
    ps.forEach(function (p) {
      var on = p === sel;
      h += '<button type="button" class="sq' + (on ? ' on' : '') + (p.value == null ? ' todo' : '') + '" aria-pressed="' + on + '"' +
        (p.value == null ? ' disabled title="' + esc(p.label) + ': value to be confirmed (TODO in data/presets.js)"' : ' data-pk="' + k + '" data-pv="' + p.value + '"' +
          (p.rel != null ? ' title="' + esc(p.label) + ': typical ' + (p.rel < 1 ? '−' : '+') + fmt(Math.abs(p.rel - 1) * 100, 0) + '% (' + esc(presetValue(k, p.value)) + ')"' : '')) + '>' +
        esc(p.typical ? 'Typical' : p.label) + '</button>';
    });
    h += '<button type="button" class="sq' + (!sel ? ' on' : '') + '" aria-pressed="' + !sel + '" data-custom="' + k + '">Custom</button></div>';
    var desc;
    if (sel) desc = '<b>' + esc(sel.typical && sel.label !== 'Typical' ? sel.label : (sel.typical ? 'Typical' : sel.label)) + '</b> · ' + esc(presetValue(k, sel.value)) +
      (sel.typical ? ' — Default for this location' : sel.rel != null ? ' (typical ' + (sel.rel < 1 ? '−' : '+') + fmt(Math.abs(sel.rel - 1) * 100, 0) + '%)' :
        sel.delta != null ? ' (typical ' + (sel.delta < 0 ? '−' : '+') + (isIP() ? fmt(Math.abs(sel.delta) * 1.8, 1) + ' °F' : fmt(Math.abs(sel.delta), 0) + ' °C') + ')' : '') +
        (sel.note ? ' — ' + esc(sel.note) : '');
    else if (S.defaults[k] != null && v != null && Math.abs(v - S.defaults[k]) < 1e-9) desc = '<b>Typical for this location</b> · ' + esc(presetValue(k, v)) + ' — Default for this location';
    else desc = '<b>Custom</b> · <span id="cv-' + k + '">' + esc(presetValue(k, v)) + '</span>';
    h += '<p class="sq-desc">' + desc + '</p>';
    if (!sel) h += numBox(k, q.label + ' (exact value)');
    else if (S.showSources) h += '<p class="src">' + esc(S.prov[k] || '') + '</p>';
    return h + '</div>';
  }
  function ratesAdded() {
    return ['cooling', 'heating'].some(function (k) { var r = parseFloat(S.rates[k][S.plant[k]]); return r > 0; });
  }
  function costSectionBody() {
    var h = '<p class="sec-note">The tool has no built-in prices. Enter your own installed-cost rates to see equipment cost on the right.</p>';
    ['cooling', 'heating'].forEach(function (kind) {
      var cur = S.plant[kind], unit = isIP() ? (kind === 'cooling' ? '$ per ton' : '$ per MBH') : '$ per kW';
      h += '<div class="qq"><div class="qq-head"><div class="qq-t"><label class="qq-label" for="f-plant-' + kind + '">' + (kind === 'cooling' ? 'Cooling plant' : 'Heating plant') + '</label>' +
        '<span class="qq-tech">Plant type and your installed-cost rate</span></div><div class="fxs">' + fxIcons(kind === 'cooling' ? 'cool' : 'heat') + '</div></div>' +
        '<select id="f-plant-' + kind + '" class="wide-sel">' + PLANTS[kind].map(function (p) { return '<option' + (p === cur ? ' selected' : '') + '>' + esc(p) + '</option>'; }).join('') + '</select>' +
        '<div class="numbox"><label class="sr" for="f-rate-' + kind + '">' + esc(cur) + ' rate</label><span class="nb-in"><span class="pfx">$</span><input id="f-rate-' + kind + '" type="number" min="0" step="10" inputmode="decimal" value="' +
        esc(rateToDisp(kind, S.rates[kind][cur] || '')) + '"><span class="sfx">' + esc(unit.replace('$ ', '')) + '</span></span></div></div>';
    });
    return h;
  }
  var COST_SEC = {id: 'cost', title: 'Equipment cost', desc: 'Your own rates, to price the equipment.'};
  function sectionStatus(sec) {
    if (sec.id === 'cost') return ratesAdded() ? {t: 'Rates added', ch: true} : {t: 'Optional', ch: false};
    if (sec.id === 'system') return sysOn() ? {t: 'Added', ch: true} : {t: 'Optional', ch: false};
    var keys = [];
    sectionQs(sec).forEach(function (q) { keys.push(q.k); (q.adia || []).forEach(function (a) { keys.push(a); }); });
    var n = changedCount(keys);
    return {t: n ? n + (n === 1 ? ' change' : ' changes') : 'Typical', ch: n > 0};
  }
  function leftPane() {
    var open = S.openSec || '';
    var h = '<div class="lp"><h1 class="lp-title">Describe your building</h1><p class="lp-sub">Typical values are filled in. Change anything — results on the right update instantly.</p>' +
      '<p class="todo-note">Presets are steps from Typical (most are 20% below or above); each says which. Use Custom for an exact value.</p>';
    if (S.mix) {
      h += '<div class="use-tabs"><span class="use-tabs-t">Inputs for</span><div role="tablist" aria-label="Use">' + S.mix.uses.map(function (u, i) {
        var on = i === S.mix.active;
        return '<button type="button" role="tab" aria-selected="' + on + '" data-use="' + i + '"' + (on ? ' class="on"' : '') + '><i class="dot" style="background:' +
          USE_COLORS[i % USE_COLORS.length] + '"></i>' + esc(shortLabel(u.type)) + '</button>';
      }).join('') + '</div><p class="sub">People &amp; equipment, fresh air (except airtightness) and schedule apply to the selected use; size and envelope to the whole building.</p></div>';
    }
    h += '<div class="acc">';
    SECTIONS.concat(S.adv ? [SYS_SEC, COST_SEC] : [COST_SEC]).forEach(function (sec, i) {
      var isOpen = open === sec.id, stt = sectionStatus(sec);
      h += '<section class="acc-sec' + (isOpen ? ' open' : '') + '" id="sec-' + sec.id + '"><h2 class="acc-h"><button type="button" class="acc-btn" aria-expanded="' + isOpen +
        '" aria-controls="body-' + sec.id + '" data-acc="' + sec.id + '"><span class="n">' + (i + 1) + '</span><span class="acc-t">' + esc(sec.title) + '</span>' +
        '<span class="schip' + (stt.ch ? ' ch' : '') + '" data-status="' + sec.id + '">' + stt.t + '</span><span class="chev" aria-hidden="true"></span></button></h2>' +
        '<div class="acc-body" id="body-' + sec.id + '"' + (isOpen ? '' : ' hidden') + '>' + (sec.id === 'cost' ? costSectionBody() : sec.id === 'system' ? sysSectionBody() :
          '<p class="sec-note">' + esc(sec.desc) + '</p>' + sectionQs(sec).map(questionHtml).join('')) + '</div></section>';
    });
    h += '</div>';
    if (S.adv) {
      h += '<section class="adv-panel" id="sec-advanced"><h2>Advanced settings</h2><div class="adv-body">';
      advancedKeys().forEach(function (k) { var f = fieldSpec(k); h += fieldHtml(f[0], f[1], f[2], f[3]); });
      h += czFieldHtml() + '</div></section>';
    }
    return h + '<div class="adv-switch"><button type="button" role="switch" class="tg' + (S.adv ? ' on' : '') + '" id="b-adv" aria-checked="' + S.adv +
      '"><span class="tg-track"><span class="tg-knob"></span></span></button><label for="b-adv"><b>Advanced settings</b><span>More inputs here: design condition, sizing, ' +
      'supply air, zones, system allowances. Engineering detail in the results.</span></label></div></div>';
  }
  function tabLabel() {
    var res = currentResult(), g = res.source === 'none' ? null : governed(res, S.sc);
    return 'Results' + (g ? ' · ' + fmt(capC(g.clg), 0) + (isIP() ? ' t' : ' kW') + ' · ' + fmt(capH(g.htg), 0) + ' ' + uH() : '');
  }
  function workspaceView() {
    var st = stationById(S.station), tab = S.wsTab || 'inputs';
    var h = '<div class="ws' + (S.setupDone && !mixEmpty() ? '' : ' ws-locked') + '" data-tab="' + tab + '"><header class="ws-head"><a class="brand" href="#workspace" aria-label="Peak Load Tool">' +
      '<svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true"><rect x="1" y="1" width="30" height="30" rx="6" fill="#15202B"/><path d="M9 22V12l7-4 7 4v10" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/><path d="M13 22v-5h6v5" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>' +
      '<span class="brand-title">Peak Load Tool</span></a>' +
      '<a class="chg" href="#campus">Campus</a><span class="ws-sp"></span><div id="ws-units">' + unitsToggle() + '</div>' +
      '<button type="button" class="btn text" id="b-reset">Reset to typical</button><span id="ws-base" class="ws-base">' + baseButtonsHtml() + '</span>' +
      '<span id="ws-cmp" class="ws-cmp">' + cmpButtonsHtml() + '</span>' +
 projectButtons() + '<button type="button" class="btn" id="b-report">Download report</button></header>' +
      '<div id="ws-top" class="ws-top">' + (S.topHtml = setupBarHtml() + splitPanelHtml()) + '</div>' +
      '<div class="ws-tabs" role="tablist" aria-label="Workspace"><button type="button" role="tab" data-wstab="inputs" aria-selected="' + (tab === 'inputs') + '">Inputs</button>' +
      '<button type="button" role="tab" data-wstab="results" aria-selected="' + (tab === 'results') + '" id="tab-results">' + esc(tabLabel()) + '</button></div>' +
      '<div class="ws-body"><section class="pane pane-in" id="pane-in" aria-label="Inputs">' + leftPane() + '</section>' +
      '<section class="pane pane-out" id="pane-out" aria-label="Results" aria-live="polite">' + rightPane() + '</section></div></div>';
    return h;
  }
  // ── System allowances: what the plant sees on top of the space load ─────
  // The peaks are ideal loads: what the spaces and their outdoor air need,
  // with no fans, reheat or distribution. These optional, user-entered
  // allowances add them as separate lines, so the space load stays visible.
  //   Fan heat (cooling): supply fan power, all taken as heat in the air
  //     stream: cooling design supply airflow x SFP (the user's W per L/s).
  //   VAV reheat (heating): an air handler that supplies cold air all winter
  //     makes the zones reheat it. At the heating design hour the boxes take
  //     at least min% of the cooling design airflow; heating that air from the
  //     supply temperature to the heating setpoint costs
  //     min x V x rho.cp x (T_heat - T_supply). The outdoor air (net of heat
  //     recovery) already in the ideal load covers part of that: the extra is
  //     max(0, that - net outdoor-air load). Often zero on a cold design day.
  //   Distribution losses: a percentage of each, from the user.
  // Sizing factors apply on top, as they do to the space load.
  var RHO_CP_AIR = 1.2041 * 1006;    // J/(m3.K): dry air at standard density (20 C, 101.325 kPa), cp 1.006 kJ/(kg.K)
  function sysInputs() {
    var p = function (v) { var x = parseFloat(v); return x > 0 ? x : 0; };
    return {sfp: p(S.energy.sfp), vav: p(S.sys.vavMin) / 100, lc: p(S.sys.lossC) / 100, lh: p(S.sys.lossH) / 100};
  }
  function sysOn() { var s = sysInputs(); return s.sfp > 0 || s.vav > 0 || s.lc > 0 || s.lh > 0; }
  function sysAllow(g, sc) {
    if (!g || !sysOn()) return null;
    var s = sysInputs(), c = g.cBlock, h = g.hBlock, out = {cooling: null, heating: null};
    if (c) {
      var fan = s.sfp > 0 && c.supply_air_m3s != null ? s.sfp * c.supply_air_m3s * 1000 : 0;
      var baseC = c.total_w + fan, lossC = baseC * s.lc;
      out.cooling = {space: c.total_w * g.cf, fan: fan * g.cf, loss: lossC * g.cf, plant: (baseC + lossC) * g.cf,
        noAirflow: s.sfp > 0 && c.supply_air_m3s == null};
    }
    if (h) {
      var reheat = 0, need = 0;
      if (s.vav > 0 && c && c.supply_air_m3s != null) {
        need = s.vav * c.supply_air_m3s * RHO_CP_AIR * Math.max(0, sc.t_heat_c - sc.cooling_supply_air_c);
        reheat = Math.max(0, need - Math.max(0, (h.outdoor_air_w || 0) - (h.heat_recovery_w || 0)));
      }
      var baseH = h.total_w + reheat, lossH = baseH * s.lh;
      out.heating = {space: h.total_w * g.hf, reheat: reheat * g.hf, reheatAsked: s.vav > 0, loss: lossH * g.hf, plant: (baseH + lossH) * g.hf};
    }
    return out;
  }
  function plantLine(kind, g, sc) {
    var a = sysAllow(g, sc), x = a && a[kind];
    if (!x) return '';
    var cool = kind === 'cooling', conv = cool ? capC : capH, dp = cool && isIP() ? 1 : 0, unit = ' ' + (cool ? uC() : uH()), parts = [];
    if (cool && x.fan > 0) parts.push('fan heat +' + fmt(conv(x.fan), dp) + unit);
    if (cool && x.noAirflow) parts.push('fan heat needs the supply airflow (run a full simulation)');
    if (!cool && x.reheatAsked) parts.push('VAV reheat +' + fmt(conv(x.reheat), dp) + unit);
    if (x.loss > 0) parts.push('distribution +' + fmt(conv(x.loss), dp) + unit);
    if (!parts.length) return '';
    return '<p class="ac-plant">At the plant: <b>' + fmt(conv(x.plant), dp) + unit + '</b><span>' + esc(parts.join(' · ')) + '</span></p>';
  }
  function sysSectionBody() {
    var sfpU = isIP() ? 'W per cfm' : 'W per L/s', sfpV = S.energy.sfp === '' || S.energy.sfp == null ? '' :
      (isIP() ? +toIP('W/(L/s)', parseFloat(S.energy.sfp)).toFixed(4) : S.energy.sfp);
    function box(id, label, tech, val, sfx, step) {
      return '<div class="qq"><div class="qq-head"><div class="qq-t"><label class="qq-label" for="' + id + '">' + esc(label) + '</label>' +
        '<span class="qq-tech">' + esc(tech) + '</span></div></div><div class="numbox"><span class="nb-in"><input id="' + id + '" type="number" min="0" step="' + step +
        '" inputmode="decimal" value="' + esc(val) + '" placeholder="none"><span class="sfx">' + esc(sfx) + '</span></span></div></div>';
    }
    return '<p class="sec-note">The peaks on the right are what the spaces need. Add what your system adds on top, from your own design; ' +
      'each shows as its own line under the peak (“At the plant”). Leave blank for none. The tool has no defaults for these.</p>' +
      box('f-sys-sfp', 'Fan power', 'Specific fan power of the supply system; all of it taken as heat in the air stream (also used for yearly energy)', sfpV, sfpU, isIP() ? 0.01 : 0.1) +
      box('f-sys-vavMin', 'VAV minimum airflow', 'Box minimum as a % of the cooling design airflow, for VAV with reheat', S.sys.vavMin, '%', 5) +
      box('f-sys-lossC', 'Cooling distribution losses', 'Duct and pipe heat gains, as a % of the cooling load', S.sys.lossC, '%', 1) +
      box('f-sys-lossH', 'Heating distribution losses', 'Duct and pipe heat losses, as a % of the heating load', S.sys.lossH, '%', 1);
  }
  var SYS_SEC = {id: 'system', title: 'System allowances', desc: 'Fan heat, reheat and distribution losses on top of the space load.'};

  // ── Campus: many buildings at one location, added up ─────────────────
  // Instant estimates give each building's own peak; their sum overstates
  // the campus peak because the buildings don't all peak in the same hour.
  // EnergyPlus runs return the hour-by-hour load on each design day
  // (hourly_means_w), so with every building run the campus total is
  // added hour by hour: its highest hour is the coincident peak.
  function zoneFor(stationId) {
    var z = stationById(stationId).climate_zone_stat;
    return envZones().indexOf(z) >= 0 || z.charAt(0) === '0' ? z : z.charAt(0);
  }
  function campusStation() { return (S.campus.station && okStationId(S.campus.station)) ? S.campus.station : S.station; }
  function campusSc(b) {
    var st = campusStation(), sc;
    if (b.sc && b.sc.station === st) sc = JSON.parse(JSON.stringify(b.sc));
    else { sc = C.defaults(D, b.type, zoneFor(st)).scenario; sc.type = b.type; }
    sc.station = st; sc.gfa_m2 = b.gfa_m2; sc.n_floors = b.n_floors;
    return sc;
  }
  function campusGov(dd, pfx) {   // governing design-day keys in a trimmed EnergyPlus run
    var a = dd['clg_db_' + S.coolPct], b = dd['clg_dp_' + S.coolPct];
    return {c: a && b ? (b.total > a.total ? 'clg_dp_' + S.coolPct : 'clg_db_' + S.coolPct) : a ? 'clg_db_' + S.coolPct : b ? 'clg_dp_' + S.coolPct : null,
      h: dd['htg_' + S.heatPct] ? 'htg_' + S.heatPct : null};
  }
  function campusRow(b) {
    var sc = campusSc(b), hash = scenarioHash(sc), ep = S.campus.ep[hash];
    if (ep) {
      var k = campusGov(ep.dd);
      return {sc: sc, hash: hash, src: 'energyplus', clg: k.c ? ep.dd[k.c].total * ep.cf : null, htg: k.h ? ep.dd[k.h].total * ep.hf : null, ep: ep};
    }
    var res = resultFor(sc, null);
    if (res.source === 'none') return {sc: sc, hash: hash, src: 'none', reason: res.reason};
    var g = governed(res, sc);
    return {sc: sc, hash: hash, src: 'surrogate', clg: g.clg, htg: g.htg, g: g};
  }
  function campusCoincident(rows) {
    if (!rows.length || rows.some(function (r) { return r.src !== 'energyplus'; })) return null;
    function sumOn(key, f) {
      var tot = null;
      rows.forEach(function (r) {
        var d = r.ep.dd[key], fac = f === 'c' ? r.ep.cf : r.ep.hf;
        if (!d || !d.hourly) { tot = tot || []; tot.missing = true; return; }
        tot = tot || d.hourly.map(function () { return 0; });
        d.hourly.forEach(function (v, i) { if (i < tot.length) tot[i] += v * fac; });
      });
      return tot;
    }
    var best = null;
    ['clg_db_' + S.coolPct, 'clg_dp_' + S.coolPct].forEach(function (k) {
      var t = sumOn(k, 'c');
      if (t && !t.missing) { var m = Math.max.apply(null, t); if (!best || m > best.peak) best = {key: k, peak: m, hourly: t, hour: t.indexOf(m)}; }
    });
    var hk = 'htg_' + S.heatPct, ht = sumOn(hk, 'h'), hbest = ht && !ht.missing ? {key: hk, peak: Math.max.apply(null, ht), hourly: ht} : null;
    if (hbest) hbest.hour = hbest.hourly.indexOf(hbest.peak);
    return {cooling: best, heating: hbest};
  }
  // One colour per building, the same in both charts (categorical, not a load scale).
  var CP_COLORS = ['#1D5FB4', '#D9822B', '#2E8B57', '#7B4FB0', '#C23B3B', '#13A3A3', '#8A6D1E', '#5B6B7B', '#D45B9A', '#0E3566',
    '#9BB8E0', '#F2B880', '#93C9A8', '#C2A8E0', '#E59A9A'];
  function campusChart(kind, rows, co) {
    var cool = kind === 'cooling', conv = cool ? capC : capH, unit = cool ? uC() : uH(), key = co.key, n = co.hourly.length;
    var W = 720, H = 220, L = 56, B = 26, T = 10, bw = (W - L - 8) / n, max = co.peak * 1.05;
    var shades = CP_COLORS, s = '<svg class="cp-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + (cool ? 'Cooling' : 'Heating') +
      ' load of the whole campus by hour on the ' + esc(DD_LABEL[key] || key) + ' design day, stacked by building">';
    [0, 0.5, 1].forEach(function (f) {
      var y = T + (H - T - B) * (1 - f);
      s += '<line x1="' + L + '" x2="' + W + '" y1="' + y + '" y2="' + y + '" class="cp-grid"/><text x="' + (L - 6) + '" y="' + (y + 4) + '" class="cp-ax" text-anchor="end">' + fmt(conv(max * f), 0) + '</text>';
    });
    for (var i = 0; i < n; i++) {
      var y0 = H - B;
      rows.forEach(function (r, j) {
        var v = r.ep.dd[key].hourly[i] * (cool ? r.ep.cf : r.ep.hf), hgt = Math.max(0, v) / max * (H - T - B);
        s += '<rect x="' + (L + i * bw + 1).toFixed(1) + '" y="' + (y0 - hgt).toFixed(1) + '" width="' + Math.max(1, bw - 2).toFixed(1) + '" height="' + hgt.toFixed(1) +
          '" fill="' + shades[j % shades.length] + '"' + (i === co.hour ? '' : ' opacity="0.75"') + '><title>' + esc(r.b.name) + ', hour ' + (i + 1) + ': ' + fmt(conv(v), 0) + ' ' + unit + '</title></rect>';
        y0 -= hgt;
      });
      if (i % 3 === 2) s += '<text x="' + (L + (i + 0.5) * bw).toFixed(1) + '" y="' + (H - 8) + '" class="cp-ax" text-anchor="middle">' + (i + 1) + ':00</text>';
    }
    s += '<text x="' + L + '" y="' + (T + 2) + '" class="cp-ax" dy="-2">' + unit + '</text></svg>';
    return '<div class="cp-chart"><h3>' + (cool ? SNOW + 'Campus cooling by hour' : FLAME + 'Campus heating by hour') + ' · ' + esc(DD_LABEL[key] || key) + '</h3>' + s +
      '<ul class="cmp-key">' + rows.map(function (r, j) { return '<li><i style="background:' + shades[j % shades.length] + '"></i>' + esc(r.b.name) + '</li>'; }).join('') + '</ul>' +
      '<p class="sub">Hour ending, on the design day. The highest hour (full colour) is the campus peak.</p></div>';
  }
  function campusView() {
    var st = campusStation(), types = D.archetypes.types, rows = S.campus.list.map(function (b) { var r = campusRow(b); r.b = b; return r; });
    var engineOn = S.engine && S.engine.available, run = S.campus.running;
    var h = '<div class="cmp"><header class="ws-head"><a class="brand" href="#workspace" aria-label="Peak Load Tool">' +
      '<svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true"><rect x="1" y="1" width="30" height="30" rx="6" fill="#15202B"/><path d="M9 22V12l7-4 7 4v10" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/><path d="M13 22v-5h6v5" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>' +
      '<span class="brand-title">Peak Load Tool</span></a><span class="ws-sp"></span><div id="ws-units">' + unitsToggle() + '</div>' +
      (rows.length ? '<button type="button" class="btn text" id="b-cp-clear">Clear all</button>' : '') +
      '<a class="btn" href="#workspace">Back to editing</a></header><div class="wrap cmp-body"><h1 class="cmp-title">Campus</h1>' +
      '<p class="sub">Add each building served by the same plant. Each uses the typical inputs for its type and location, at the size you give, or the inputs it had in the workspace. ' +
      'Design condition: cooling ' + S.coolPct + '%, heating ' + S.heatPct + '%. System allowances are not included.</p>' +
      '<div class="cp-loc"><label for="f-cp-station">Location</label>' + locationField('f-cp-station', st) + '</div>';
    var aU = isIP() ? 'ft²' : 'm²', conv = function (m2) { return isIP() ? Math.round(m2 * C.FT2_PER_M2) : Math.round(m2); };
    h += '<section class="card"><div class="scroll-x"><table class="t cp-t"><thead><tr><th>Building</th><th>Type</th><th>Floor area (' + aU + ')</th><th>Floors</th>' +
      '<th class="num">Cooling (' + uC() + ')</th><th class="num">Heating (' + uH() + ')</th><th>Source</th><th><span class="sr">Remove</span></th></tr></thead><tbody>';
    rows.forEach(function (r, i) {
      var b = r.b, dpc = isIP() ? 0 : 0;
      h += '<tr><td><input class="cp-in cp-name" data-cb="name" data-i="' + i + '" value="' + esc(b.name) + '" maxlength="60" aria-label="Building name"></td>' +
        '<td><select class="cp-in" data-cb="type" data-i="' + i + '" aria-label="Building type">' + Object.keys(types).map(function (k) {
          return '<option value="' + k + '"' + (k === b.type ? ' selected' : '') + '>' + esc(types[k].label) + '</option>'; }).join('') + '</select>' +
          (b.sc ? '<span class="rk-hint">workspace inputs</span>' : '') + '</td>' +
        '<td><input class="cp-in cp-num" type="number" min="1" step="1000" data-cb="gfa" data-i="' + i + '" value="' + conv(b.gfa_m2) + '" aria-label="Floor area"></td>' +
        '<td><input class="cp-in cp-fl" type="number" min="1" max="60" step="1" data-cb="floors" data-i="' + i + '" value="' + b.n_floors + '" aria-label="Floors"></td>' +
        (r.src === 'none' ? '<td class="num">—</td><td class="num">—</td><td class="cp-src">' + (r.reason === 'loading' ? 'Loading…' : 'Needs EnergyPlus') + '</td>' :
          '<td class="num">' + fmt(capC(r.clg), dpc) + '</td><td class="num">' + fmt(capH(r.htg), 0) + '</td><td class="cp-src">' + (r.src === 'energyplus' ? 'EnergyPlus' : srcText(r.g)) + '</td>') +
        '<td><button type="button" class="btn text" data-cp-del="' + i + '" aria-label="Remove ' + esc(b.name) + '">Remove</button></td></tr>';
    });
    var ok = rows.filter(function (r) { return r.src !== 'none'; }), sumC = 0, sumH = 0;
    ok.forEach(function (r) { sumC += r.clg; sumH += r.htg; });
    if (rows.length) {
      var totA = rows.reduce(function (t, r) { return t + r.b.gfa_m2; }, 0);
      h += '<tr class="cp-sum"><th scope="row">Sum of building peaks</th><td></td><td>' + fmt(conv(totA), 0) + '</td><td></td><td class="num">' + fmt(capC(sumC), 0) + '</td><td class="num">' + fmt(capH(sumH), 0) + '</td><td class="cp-src">' +
        (ok.length < rows.length ? (rows.length - ok.length) + ' missing' : '') + '</td><td></td></tr>';
    }
    h += '</tbody></table></div><div class="actions"><button type="button" class="btn secondary" id="b-cp-add">Add a building</button>' +
      '<button type="button" class="btn secondary" id="b-cp-addws">Add the workspace building</button></div></section>';
    if (!rows.length) return h + '</div></div>';
    var co = campusCoincident(rows), allEp = !!co;
    h += '<section class="card cp-res"><h2>Campus peak</h2>';
    if (co && co.cooling && co.heating) {
      var dC = co.cooling.peak / sumC, dH = co.heating.peak / sumH;
      h += '<div class="cp-kpis"><div class="cmp-peak cool"><span class="cmp-pl">' + SNOW + 'Cooling, campus peak</span><span class="cmp-pn">' + fmt(capC(co.cooling.peak), 0) + '<em>' + uC() + '</em></span>' +
        '<span class="cmp-cost">' + esc(DD_LABEL[co.cooling.key] || co.cooling.key) + ', hour ending ' + (co.cooling.hour + 1) + ':00 · sum of building peaks ' + fmt(capC(sumC), 0) + ' ' + uC() +
        ' · diversity factor ' + fmt(dC, 2) + '</span></div>' +
        '<div class="cmp-peak heat"><span class="cmp-pl">' + FLAME + 'Heating, campus peak</span><span class="cmp-pn">' + fmt(capH(co.heating.peak), 0) + '<em>' + uH() + '</em></span>' +
        '<span class="cmp-cost">' + esc(DD_LABEL[co.heating.key] || co.heating.key) + ', hour ending ' + (co.heating.hour + 1) + ':00 · sum of building peaks ' + fmt(capH(sumH), 0) + ' ' + uH() +
        ' · diversity factor ' + fmt(dH, 2) + '</span></div></div>' +
        '<p class="sub">Diversity factor = campus peak ÷ sum of building peaks. All buildings see the same design day, so this is the diversity from when each building peaks, not from different weather.' +
        (dC > 0.98 && dH > 0.98 ? ' Here the buildings peak in the same hour, so the campus peak equals the sum. Buildings given typical inputs share their type\'s opening hours; where yours differ, set each building\'s hours in the workspace and add it with <b>Add the workspace building</b>.' : '') + '</p>' +
        campusChart('cooling', rows, co.cooling) + campusChart('heating', rows, co.heating);
    } else {
      h += '<p class="sub">The sum above adds each building\'s own peak, which overstates the campus peak when buildings peak at different hours. ' +
        'The campus peak needs the hour-by-hour load of every building, which comes from a full EnergyPlus run of each (in your browser' +
        (engineOn && window.EPBrowser ? ', up to ' + window.EPBrowser.maxParallel + ' at a time' : '') + ').</p>';
    }
    var need = rows.filter(function (r) { return r.src !== 'energyplus'; }).length;
    h += '<div class="actions"><button type="button" class="btn" id="b-cp-run"' + (engineOn && !run && need ? '' : ' disabled') + '>' +
      (run ? esc(run) : need ? 'Run ' + need + ' building' + (need === 1 ? '' : 's') + ' in EnergyPlus' : 'All buildings run in EnergyPlus') + '</button></div>' +
      (S.campus.error ? '<p class="note warn">' + esc(S.campus.error) + '</p>' : '') + (!engineOn && S.engine ? '<p class="sub">' + esc(S.engine.reason || '') + '</p>' : '');
    return h + '</section></div></div>';
  }
  // Run every building not yet run, a few at a time; keep only what the
  // campus sum needs (each design day's peak and hour-by-hour load).
  function campusRun() {
    if (!window.EPBrowser || S.campus.running) return;
    var todo = S.campus.list.map(campusSc).filter(function (sc) { return !S.campus.ep[scenarioHash(sc)]; }), done = 0, total = todo.length, failed = [];
    if (!total) return;
    S.campus.error = null;
    S.campus.running = 'Running 0 of ' + total + '…'; render();
    var queue = todo.slice(), workers = Math.max(1, Math.min(window.EPBrowser.maxParallel || 1, total));
    function body(sc) { var o = {}; Object.keys(D.fields).forEach(function (k) { if (sc[k] !== undefined) o[k] = sc[k]; }); o.station = sc.station; o.type = sc.type; return o; }
    function next() {
      var sc = queue.shift();
      if (!sc) return Promise.resolve();
      return window.EPBrowser.run(body(sc), function () {}).then(function (res) {
        if (res && res.ok !== false && res.design_days) {
          var dd = {};
          Object.keys(res.design_days).forEach(function (k) {
            var d = res.design_days[k];
            dd[k] = {total: d.block.total_w, hourly: d.hourly_means_w || null, time: d.block.time};
          });
          S.campus.ep[scenarioHash(sc)] = {cf: sc.cooling_sizing_factor, hf: sc.heating_sizing_factor, dd: dd};
        } else failed.push((res && res.error) || 'EnergyPlus run failed');
      }, function (e) { failed.push(String(e && e.message || e)); }).then(function () {
        done++; S.campus.running = 'Running ' + done + ' of ' + total + '…'; if (currentView() === 'campus') render();
        return next();
      });
    }
    var ps = []; for (var i = 0; i < workers; i++) ps.push(next());
    Promise.all(ps).then(function () {
      S.campus.running = null;
      if (failed.length) S.campus.error = failed.length + ' run' + (failed.length === 1 ? '' : 's') + ' failed: ' + failed[0];
      render();
    });
  }
  // ── Adiabatic surfaces and infiltration per facade area ────────────────
  var ADIA = [['adiabatic_wall_n', 'North wall'], ['adiabatic_wall_e', 'East wall'], ['adiabatic_wall_s', 'South wall'],
    ['adiabatic_wall_w', 'West wall'], ['adiabatic_roof', 'Roof'], ['adiabatic_floor', 'Ground floor']];
  var ADIA_LABEL = {};
  ADIA.forEach(function (a) { ADIA_LABEL[a[0]] = a[1] + ' adiabatic'; });
  // Which compass side each side of the footprint faces after rotation, as
  // engine/lib/idf.py facing(): the footprint's long sides face building
  // south and north, its short sides east and west.
  function facadeSides(sc) {
    var plate = sc.gfa_m2 / sc.n_floors, L = Math.sqrt(plate * sc.aspect_ratio), W = plate / L, th = +sc.north_axis_deg || 0;
    return [[180, L], [90, W], [0, L], [270, W]].map(function (x) {
      var az = ((x[0] + th) % 360 + 360) % 360;
      return {dir: 'nesw'.charAt(Math.floor(az / 90 + 0.5) % 4), len: x[1]};
    });
  }
  // Exposed (non-adiabatic) wall length around one floor, and the floor plate.
  function facadeGeom(sc) {
    var plate = sc.gfa_m2 / sc.n_floors, perim = 0;
    facadeSides(sc).forEach(function (f) { if (!sc['adiabatic_wall_' + f.dir]) perim += f.len; });
    return {plate: plate, perim: perim};
  }
  // The engine spreads infiltration_ach (per floor volume) over the exposed
  // walls, so a rate per m2 of exposed facade converts exactly:
  //   ACH = q (m3/s per m2 facade) x exposed perimeter x 3600 / floor plate area
  // (the floor-to-floor height cancels).
  function achToFacade(sc, ach) {
    var g = facadeGeom(sc);
    return g.perim > 0 ? ach * g.plate / (g.perim * 3600) * 1000 : null;       // L/s per m2 facade
  }
  function facadeToAch(sc, q) {
    var g = facadeGeom(sc);
    return g.plate > 0 ? q / 1000 * g.perim * 3600 / g.plate : 0;
  }
  function facadeText(sc, ach) {
    var q = achToFacade(sc, ach);
    if (q == null) return 'no exposed walls';
    return isIP() ? fmt(toIP('L/s-m2', q), 3) + ' cfm/ft² facade' : fmt(q, 2) + ' L/s·m² facade';
  }
  // Once the user has typed a facade rate, keep it when the geometry or the
  // adiabatic walls change (the stored air-change rate follows).
  function syncInfiltration() {
    if (S.infFacade == null || !S.sc) return;
    var a = facadeToAch(S.sc, S.infFacade), f = D.fields.infiltration_ach || {};
    if (f.max !== undefined) a = Math.max(f.min, Math.min(f.max, a));
    S.sc.infiltration_ach = +a.toPrecision(6);
  }
  function adiaTrained(on) {
    var m = SUR[modelKeyFor(S.type, S.station)], v = (m && m.varied_flags) || [];
    return on.every(function (a) { return v.indexOf(a[0]) >= 0; });
  }
  // Per-surface toggles under the wall, roof and ground-floor questions:
  // exposed to outdoors, or shared with conditioned space (adiabatic).
  function adiaToggles(q) {
    var names = {}; ADIA.forEach(function (a) { names[a[0]] = a[1]; });
    var on = ADIA.filter(function (a) { return q.adia.indexOf(a[0]) >= 0 && S.sc[a[0]]; });
    var walls = q.adia.length > 1;
    var h = '<div class="adia-tg' + (walls ? ' walls' : '') + '" role="group" aria-label="' + esc(q.label) + ': exposed or adiabatic">' + q.adia.map(function (k) {
      var v = !!S.sc[k];
      return '<button type="button" role="switch" class="tg' + (v ? ' on' : '') + '" aria-checked="' + v + '" data-adia="' + k + '">' +
        '<span class="tg-track" aria-hidden="true"><span class="tg-knob"></span></span><span class="tg-txt"><span class="tg-l">' +
        esc(walls ? names[k] : 'Adiabatic') + '</span>' + (walls ? '<span class="tg-s">' + (v ? 'Adiabatic' : 'Exposed') + '</span>' : '') + '</span></button>';
    }).join('') + '</div>';
    var all = on.length === q.adia.length, msg;
    if (walls) msg = !on.length ? 'Switch on any wall shared with a conditioned neighbour (a party wall).' :
      (all ? 'All walls are adiabatic: no wall or window heat flow, no air leaks, so wall insulation is not used.' :
        'Adiabatic walls pass no heat and have no windows or air leaks.');
    else if (q.adia[0] === 'adiabatic_roof') msg = all ? 'Shared with conditioned space above (e.g. more floors of a larger building): no heat flows through it, so roof insulation is not used.' :
      'Switch on if conditioned space sits above (e.g. more floors of a larger building).';
    else msg = all ? 'Over conditioned space (e.g. floors below in a larger building): no heat flows through it, so the slab value is not used.' :
      'Switch on if conditioned space sits below (e.g. floors below in a larger building).';
    h += '<p class="tg-note">' + esc(msg) + (on.length && !adiaTrained(on) ? ' <b>The instant estimate for this building type and location is not trained for this yet: run a full simulation.</b>' : '') + '</p>';
    return h;
  }

  // ── Compare: up to three saved options side by side ─────────────────
  var CMP_MAX = 3;
  function cmpSavedIndex() {
    var h = scenarioHash(S.sc);
    for (var i = 0; i < S.compare.length; i++) if (S.compare[i].type === S.type && scenarioHash(S.compare[i].sc) === h) return i;
    return -1;
  }
  function cmpButtonsHtml() {
    if (S.mix) return '<button type="button" class="btn secondary" disabled title="Comparing options works for one use for now">Save to compare</button>';
    var n = S.compare.length, at = cmpSavedIndex(), save, nAll = n + (S.baseline ? 1 : 0);
    if (at >= 0) save = '<button type="button" class="btn secondary" disabled>✓ Saved · ' + esc(S.compare[at].name) + '</button>';
    else if (n >= CMP_MAX) save = '<button type="button" class="btn secondary" disabled title="Remove one on the Compare page to save another">' + CMP_MAX + ' saved (most)</button>';
    else save = '<button type="button" class="btn secondary" id="b-cmp-save">Save to compare</button>';
    return save + (nAll ? '<a class="btn' + (nAll >= 2 ? '' : ' secondary') + '" href="#compare">Compare (' + nAll + ')</a>' : '');
  }
  function cmpButtons() { var el = document.getElementById('ws-cmp'); if (el) el.innerHTML = cmpButtonsHtml(); }
  // Baseline: saved inputs (and their EnergyPlus run, if any) that results are compared against.
  function baseButtonsHtml() {
    if (S.mix) return '<button type="button" class="btn secondary" disabled title="Baselines work for one use for now">Save as baseline</button>';
    if (!S.baseline) return '<button type="button" class="btn secondary" id="b-base" title="Keep these inputs; results then show the change from them">Save as baseline</button>';
    var same = scenarioHash(S.baseline.sc) === scenarioHash(S.sc);
    return (same ? '<button type="button" class="btn secondary" disabled title="These inputs are your baseline">✓ Baseline</button>'
      : '<button type="button" class="btn secondary" id="b-base" title="Replace the baseline with the current inputs">New baseline</button>') +
      '<button type="button" class="btn text base-x" id="b-clear" title="Clear the baseline" aria-label="Clear the baseline">×</button>';
  }
  function baseButtons() { var el = document.getElementById('ws-base'); if (el) el.innerHTML = baseButtonsHtml(); }
  function cmpSave() {
    if (S.compare.length >= CMP_MAX || cmpSavedIndex() >= 0) return;
    var used = S.compare.map(function (o) { return o.name; });
    var letter = 'ABC'.split('').filter(function (l) { return used.indexOf('Option ' + l) < 0; })[0] || String(S.compare.length + 1);
    var ep = null;
    if (S.ep && S.ep.hash === scenarioHash(S.sc)) { ep = {hash: S.ep.hash, run: JSON.parse(JSON.stringify(S.ep.run))}; delete ep.run.idf; }
    S.compare.push({name: 'Option ' + letter, type: S.type, station: S.station, czOverride: S.czOverride, sc: JSON.parse(JSON.stringify(S.sc)), ep: ep});
    save(); cmpButtons();
  }
  function cmpOpen(i) {               // i = -1 opens the baseline
    var o = i < 0 ? baselineOption() : S.compare[i];
    if (!o) return;
    S.type = o.type; S.station = o.station; S.czOverride = o.czOverride || null;
    var d = C.defaults(D, S.type, o.sc.climate_zone);
    S.prov = d.provenance; S.verify = d.verify; S.defaults = d.scenario;
    S.sc = JSON.parse(JSON.stringify(o.sc)); S.ep = o.ep; S.custom = {}; S.rebuild = true;
    location.hash = '#workspace';
  }
  function baselineOption() {
    if (!S.baseline) return null;
    var sc = S.baseline.sc;
    return {name: 'Baseline', type: S.baseline.type || sc.type || S.type, station: S.baseline.station || sc.station || S.station,
      czOverride: S.baseline.czOverride || null, sc: sc, ep: S.baseline.ep};
  }
  // An option's name, tagged so renaming it updates every mention in place.
  function optName(o) {
    var i = S.compare.indexOf(o);
    return '<span data-opt="' + (i < 0 ? 'b' : i) + '">' + esc(o.name) + '</span>';
  }
  function cmpResult(o) {
    var res = resultFor(o.sc, o.ep);
    return res.source === 'none' ? null : governed(res, o.sc);
  }
  // Signed percent change, from the unrounded loads.
  function pctChange(w, w0) {
    if (w == null || !w0) return '';
    var p = (w - w0) / w0 * 100;
    return (p < 0 ? '−' : '+') + fmt(Math.abs(p), 1) + '%';
  }
  function cmpDelta(kind, g, g0, name0) {
    if (!g || !g0) return '';
    var cool = kind === 'cooling', conv = cool ? capC : capH, dp = cool && isIP() ? 1 : 0, unit = cool ? uC() : uH();
    var d = conv(cool ? g.clg : g.htg) - conv(cool ? g0.clg : g0.htg);
    if (Math.abs(d) < Math.pow(10, -dp) / 2) return '<span class="dchip same">Same as ' + name0 + '</span>';
    var c1 = plantCost(kind, cool ? g.clg : g.htg), c0 = plantCost(kind, cool ? g0.clg : g0.htg), dc = c1 != null && c0 != null ? c1 - c0 : null;
    return '<span class="dchip ' + (d < 0 ? 'down' : 'up') + '">' + (d < 0 ? '▼ ' : '▲ ') + fmt(Math.abs(d), dp) + ' ' + unit +
      ' (' + pctChange(cool ? g.clg : g.htg, cool ? g0.clg : g0.htg) + ')' + (dc != null && Math.round(dc) !== 0 ? ' · ' + (dc < 0 ? '−' : '+') + '$' + fmt(Math.abs(dc), 0) : '') + ' vs ' + name0 + '</span>';
  }
  // One bar per option, all on the same scale, split by where the load comes from.
  function cmpBars(kind, gs) {
    var cool = kind === 'cooling', conv = cool ? capC : capH, dp = cool && isIP() ? 1 : 0, unit = cool ? uC() : uH();
    var max = 0;
    gs.forEach(function (x) { if (x.g) max = Math.max(max, cool ? x.g.clg : x.g.htg); });
    var h = '<div class="cmp-chart"><h3>' + (cool ? SNOW + 'Cooling peak' : FLAME + 'Heating peak') + '</h3>';
    var w0 = gs[0].g && (cool ? gs[0].g.clg : gs[0].g.htg);
    gs.forEach(function (x, i) {
      var w = x.g && (cool ? x.g.clg : x.g.htg), bd = x.g && groupedBreakdown(kind, x.g), bar;
      if (!x.g) bar = '<span class="cmp-none">No result</span>';
      else if (bd) {
        var gross = bd.parts.reduce(function (t, p) { return t + p.w; }, 0);
        bar = '<div class="stack cmp-stack" style="width:' + (w / max * 100) + '%" role="img" aria-label="Breakdown: ' +
          bd.parts.map(function (p) { return p.label + ' ' + fmt(p.w / gross * 100, 0) + '%'; }).join(', ') + '">' +
          bd.parts.map(function (p) { return '<span style="width:' + (p.w / gross * 100) + '%;background:' + p.shade + '" title="' + esc(p.label) + ' ' + fmt(p.w / gross * 100, 0) + '%"></span>'; }).join('') + '</div>';
      } else bar = '<div class="stack cmp-stack" style="width:' + (w / max * 100) + '%"><span style="width:100%;background:' + BD_SHADES[kind][1] + '"></span></div>';
      h += '<div class="cmp-row"><span class="cmp-rl">' + optName(x.o) + '</span><div class="cmp-track">' + bar + '</div><span class="cmp-rv num">' +
        (x.g ? fmt(conv(w), dp) + ' ' + unit : '—') +
        (i && x.g && w0 && Math.abs(conv(w) - conv(w0)) >= Math.pow(10, -dp) / 2
          ? '<span class="cmp-pct ' + (w < w0 ? 'down' : 'up') + '">' + pctChange(w, w0) + '</span>' : '') + '</span></div>';
    });
    return h + '<ul class="cmp-key">' + BD_GROUPS[kind].map(function (gr, i) { return '<li><i style="background:' + BD_SHADES[kind][i] + '"></i>' + esc(gr[1]) + '</li>'; }).join('') + '</ul></div>';
  }
  function cmpInputs(gs) {
    var opts = gs.map(function (x) { return x.o; }), all = S.cmpAll, rows = '', nDiff = 0;
    function line(label, vals, sub) {
      var diff = vals.some(function (v) { return v !== vals[0]; });
      if (diff) nDiff++;
      if (!diff && !all) return '';
      return '<tr' + (diff ? ' class="diff"' : '') + '><th scope="row">' + esc(label) + (sub ? '<span class="rk-hint">' + esc(sub) + '</span>' : '') + '</th>' +
        vals.map(function (v, i) { return '<td' + (i && v !== vals[0] ? ' class="chg"' : '') + '>' + esc(v) + '</td>'; }).join('') + '</tr>';
    }
    function group(title, body) { return body ? '<tr class="grp"><th colspan="' + (opts.length + 1) + '">' + esc(title) + '</th></tr>' + body : ''; }
    rows += group('Building', line('Building type', opts.map(function (o) { return D.archetypes.types[o.type].label; })) +
      line('Location', opts.map(function (o) { return stationById(o.station).label; })));
    var asked = {};
    SECTIONS.forEach(function (sec) {
      rows += group(sec.title, sec.qs.map(function (q) {
        asked[q.k] = true;
        var adia = !q.adia ? '' : line(q.label + ': adiabatic', opts.map(function (o) {
          var on = ADIA.filter(function (a) { return q.adia.indexOf(a[0]) >= 0 && o.sc[a[0]]; }).map(function (a) { return a[1].toLowerCase(); });
          return on.length ? (q.adia.length > 1 ? on.join(', ') : 'yes') : 'no';
        }));
        return adia + line(q.label, opts.map(function (o) { return o.sc[q.k] == null ? '–' : presetValue(q.k, o.sc[q.k]); }), q.tech);
      }).join(''));
    });
    var adv = '';
    GROUPS.forEach(function (g) { g.fields.forEach(function (f) {
      if (asked[f[0]]) return;
      adv += line(f[1], opts.map(function (o) { var v = o.sc[f[0]]; return v == null ? '–' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : presetValue(f[0], v); }));
    }); });
    rows += group('Advanced settings', adv);
    var h = '<section class="card cmp-inputs"><div class="r-head"><h2>The options</h2><button type="button" class="btn text" id="b-cmp-all">' +
      (all ? 'Show only differences' : 'Show all inputs') + '</button></div>' +
      '<p class="sub">' + (opts.length < 2 ? 'Every input of this option.' : nDiff ? nDiff + ' input' + (nDiff === 1 ? '' : 's') + ' differ' + (nDiff === 1 ? 's' : '') +
        '. Values that differ from ' + optName(opts[0]) + ' are marked.' : 'All inputs are the same.') + '</p>';
    if (!rows) return h + '</section>';
    return h + '<div class="scroll-x"><table class="t cmp-t"><thead><tr><th>Input</th>' + opts.map(function (o) { return '<th>' + optName(o) + '</th>'; }).join('') +
      '</tr></thead><tbody>' + rows + '</tbody></table></div></section>';
  }
  function compareView() {
    var gs = S.compare.map(function (o, i) { return {o: o, g: cmpResult(o), idx: i}; });
    var bo = baselineOption();
    if (bo) gs.unshift({o: bo, g: cmpResult(bo), base: true});
    var h = '<div class="cmp"><header class="ws-head"><a class="brand" href="#workspace" aria-label="Peak Load Tool">' +
      '<svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true"><rect x="1" y="1" width="30" height="30" rx="6" fill="#15202B"/><path d="M9 22V12l7-4 7 4v10" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/><path d="M13 22v-5h6v5" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>' +
      '<span class="brand-title">Peak Load Tool</span></a><span class="ws-sp"></span><div id="ws-units">' + unitsToggle() + '</div>' +
      (gs.length ? '<button type="button" class="btn text" id="b-cmp-clear">Clear all</button>' : '') +
      '<a class="btn" href="#workspace">Back to editing</a></header><div class="wrap cmp-body"><h1 class="cmp-title">Compare options</h1>';
    if (!gs.length) return h + '<p class="sub">Nothing saved yet. In the workspace, select <b>Save as baseline</b> for your starting point and <b>Save to compare</b> for each option you want to see side by side (up to ' + CMP_MAX + ').</p></div></div>';
    if (gs.length < 2 || (S.cmpAll && gs.length < 2)) S.cmpAll = gs.length < 2 ? true : S.cmpAll;
    h += '<p class="sub">' + (gs.length < 2 ? 'Save another option in the workspace to compare it with this one. ' : 'Changes are shown against ' + (gs[0].base ? 'your baseline' : optName(gs[0].o)) + '. ') +
      'Design condition: cooling ' + S.coolPct + '%, heating ' + S.heatPct + '%.</p>';
    h += '<div class="cmp-cards" style="--n:' + gs.length + '">';
    gs.forEach(function (x, i) {
      var g = x.g, ep = g && g.source === 'energyplus';
      h += '<article class="card cmp-card' + (x.base ? ' cmp-base' : '') + '"><div class="cmp-ch">' + (x.base ? '<span class="cmp-name cmp-name-base">Baseline</span>'
        : '<input class="cmp-name" id="cmp-name-' + x.idx + '" value="' + esc(x.o.name) + '" maxlength="40" aria-label="Name of this option">') +
        (g ? '<span class="badge-src ' + (ep ? 'ep' : (g.failed ? 'ind' : 'sur')) + '">' + srcText(g) + '</span>' : '') + '</div>' +
        '<p class="cmp-ctx">' + esc(D.archetypes.types[x.o.type].label) + ' · ' + esc(stationById(x.o.station).label) + '</p>';
      if (!g) h += '<p class="sub">No instant estimate for this option. Open it and run a full simulation.</p>';
      else ['cooling', 'heating'].forEach(function (kind) {
        var cool = kind === 'cooling', w = cool ? g.clg : g.htg, c = plantCost(kind, w);
        h += '<div class="cmp-peak ' + (cool ? 'cool' : 'heat') + '"><span class="cmp-pl">' + (cool ? SNOW + 'Cooling peak' : FLAME + 'Heating peak') + '</span>' +
          '<span class="cmp-pn">' + fmt(cool ? capC(w) : capH(w), cool && isIP() ? 1 : 0) + '<em>' + (cool ? uC() : uH()) + '</em></span>' +
          (c != null ? '<span class="cmp-cost">Equipment $' + fmt(c, 0) + '</span>' : '') + (i ? cmpDelta(kind, g, gs[0].g, optName(gs[0].o)) : '') + '</div>';
      });
      h += '<div class="actions">' + (x.base ? '<button type="button" class="btn secondary" data-cmp-base-open="1">Open</button><button type="button" class="btn text" data-base-clear="1">Clear baseline</button>'
        : '<button type="button" class="btn secondary" data-cmp-open="' + x.idx + '">Open</button><button type="button" class="btn text" data-cmp-del="' + x.idx + '">Remove</button>') + '</div></article>';
    });
    h += '</div><section class="card cmp-graph"><h2>Where each peak comes from</h2><p class="sub">Bars share one scale, so their lengths compare directly.</p>' +
      cmpBars('cooling', gs) + cmpBars('heating', gs) + '</section>';
    return h + cmpInputs(gs) + '</div></div>';
  }
  // ── Right pane (v3) ───────────────────────────────────────────────────
  // Breakdown groups per load, each with a fixed shade of the load's hue.
  var BD_GROUPS = {
    cooling: [['sun', 'Sun through windows', ['window_solar']], ['inside', 'Lights & equipment', ['lighting', 'equipment']],
      ['air', 'Fresh air', ['ventilation']], ['people', 'People', ['people']],
      ['shell', 'Walls, roof & glass', ['walls', 'roof', 'ground_floor', 'window_conduction']], ['leaks', 'Air leaks', ['infiltration']]],
    heating: [['air', 'Fresh air', ['ventilation']], ['shell', 'Walls & roof', ['walls', 'roof', 'ground_floor']],
      ['win', 'Windows', ['window_conduction', 'window_solar']], ['leaks', 'Air leaks', ['infiltration']]]
  };
  var BD_SHADES = {cooling: ['#0E3566', '#1D5FB4', '#4A80C7', '#7AA3D8', '#A9C4E7', '#CFDDF2'],
    heating: ['#6A2C07', '#B4500F', '#D97B3D', '#EDB085']};
  var CREDIT_LABEL = {heat_recovery: 'Heat recovery', internal_mass: 'Heat stored in the structure', people: 'People',
    lighting: 'Lighting', equipment: 'Equipment', window_solar: 'Sun'};
  function groupedBreakdown(kind, g) {
    var groups = g.result.groups && g.result.groups[kind];
    if (!groups) return null;
    var rows = breakdownRows(groups, kind === 'cooling' ? g.cBlock : g.hBlock, kind === 'cooling' ? g.cf : g.hf), by = {}, credits = [];
    rows.forEach(function (r) { by[r.key] = r.w; });
    var used = {}, out = BD_GROUPS[kind].map(function (gr, i) {
      var v = 0; gr[2].forEach(function (k) { if (by[k] > 0) { v += by[k]; used[k] = true; } });
      return {id: gr[0], label: gr[1], w: v, shade: BD_SHADES[kind][i]};
    });
    Object.keys(by).forEach(function (k) {
      if (used[k]) return;
      if (by[k] < 0) credits.push({label: CREDIT_LABEL[k] || COMP_LABEL[k] || k, w: by[k]});
      else if (by[k] > 0) out[kind === 'cooling' ? 4 : 1].w += by[k];      // anything else positive: with the envelope
    });
    return {parts: out.filter(function (x) { return x.w > 0; }), credits: credits};
  }
  function whereFrom(kind, g) {
    var bd = groupedBreakdown(kind, g);
    if (!bd) return '<p class="sub">The breakdown comes with a full simulation for this case.</p>';
    var gross = bd.parts.reduce(function (t, x) { return t + x.w; }, 0), conv = kind === 'cooling' ? capC : capH, dp = kind === 'cooling' && isIP() ? 1 : 0;
    var h = '<div class="stack" role="img" aria-label="' + (kind === 'cooling' ? 'Cooling' : 'Heating') + ' load by source: ' +
      bd.parts.map(function (x) { return x.label + ' ' + fmt(x.w / gross * 100, 0) + '%'; }).join(', ') + '">';
    bd.parts.forEach(function (x) { h += '<span style="width:' + (x.w / gross * 100) + '%;background:' + x.shade + '" title="' + esc(x.label) + ' ' + fmt(x.w / gross * 100, 0) + '%"></span>'; });
    h += '</div><ul class="wf-key">';
    bd.parts.forEach(function (x) {
      h += '<li><i style="background:' + x.shade + '"></i><span>' + esc(x.label) + '</span><b>' + fmt(x.w / gross * 100, 0) + '%</b></li>';
    });
    h += '</ul>';
    if (bd.credits.length) h += '<p class="wf-note">Lowers the peak: ' + bd.credits.map(function (c) { return esc(c.label) + ' −' + fmt(Math.abs(conv(c.w)), dp) + ' ' + (kind === 'cooling' ? uC() : uH()); }).join(', ') + '.</p>';
    return h;
  }
  function peakPhrase(key, time) {
    var p = (key || '').split('_'), s;
    if (p[0] === 'htg') s = 'the coldest winter day (' + p[1] + '% heating design day)';
    else if (p[1] === 'db') s = 'the hottest summer day (' + p[2] + '% dry-bulb design day)';
    else s = 'a very humid summer day (' + p[2] + '% dew-point design day)';
    if (time && /^\d{1,2}:\d{2}/.test(time)) {
      var hh = Math.round(+time.split(':')[0] + (+time.split(':')[1]) / 60) % 24;
      s += ', ~' + (hh === 0 ? 'midnight' : hh === 12 ? 'noon' : (hh % 12) + (hh < 12 ? ' am' : ' pm'));
    }
    return 'Peak on ' + s;
  }
  function plantCost(kind, w) {
    var r = parseFloat(S.rates[kind][S.plant[kind]]);
    if (!(r > 0) || w == null) return null;
    return (kind === 'cooling' ? tons(w) : mbh(w)) * r;
  }
  // " on 21 July": the date of the station's design day that sets this peak.
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function ddDate(key) {
    var st = stationById(S.station), r = key && st && st.design_days && st.design_days[key];
    return r && r.month ? ' on ' + r.day + ' ' + MONTHS[r.month - 1] : '';
  }
  // Heat given off inside at full use (W): people at their activity level
  // (total heat, sensible + latent), lighting and equipment, from the inputs.
  // For mixed use, each use's figures weighted by its share. The heating
  // design day leaves these out (engine/lib/idf.py), so they are shown beside it.
  function internalGains() {
    function one(sc) {
      var a = sc.gfa_m2;
      return {people: sc.m2_per_person > 0 ? a / sc.m2_per_person * sc.activity_w_per_person : 0, light: a * sc.lpd_w_m2, equip: a * sc.epd_w_m2};
    }
    if (!S.mix) return one(S.sc);
    syncActive();
    var t = {people: 0, light: 0, equip: 0};
    S.mix.uses.forEach(function (u, i) { var x = one(useScenario(i)); ['people', 'light', 'equip'].forEach(function (k) { t[k] += x[k] * u.share / 100; }); });
    return t;
  }
  function gainsLine(g) {
    var ig = internalGains(), tot = ig.people + ig.light + ig.equip;
    if (!(tot > 0) || !g || !(g.htg > 0)) return '';
    var r = tot / g.htg;
    return '<p class="ac-gains"><b>Not counted:</b> people, lighting and equipment give off about <b>' + fmt(capH(tot), 0) + ' ' + uH() +
      '</b> at full use (people ' + fmt(capH(ig.people), 0) + ', lighting ' + fmt(capH(ig.light), 0) + ', equipment ' + fmt(capH(ig.equip), 0) + '), ' +
      (r >= 1 ? 'more than this peak' : fmt(r * 100, 0) + '% of it') + '. The heating design day leaves them out, as is standard: they can\'t be counted on at night or when empty.</p>';
  }
  function answerCardV3(kind, g, ref, refName) {
    var cool = kind === 'cooling', cls = cool ? 'cool' : 'heat';
    var h = '<article class="acard ' + cls + (g ? '' : ' grey') + '"><div class="ac-left"><div class="ac-label">' + (cool ? SNOW : FLAME) +
      (cool ? 'Cooling' : 'Heating') + ' peak load' + ddDate(g && (cool ? g.cKey : g.hKey)) + '</div>';
    if (!g) {
      return h + '<div class="ac-num">—<span>' + (cool ? uC() : uH()) + '</span></div><p class="ac-when">Run a full simulation to get this number.</p></div>' +
        '<div class="ac-right"><div class="ac-rt">Where it comes from</div><p class="sub">Appears with the result.</p></div></article>';
    }
    var w = cool ? g.clg : g.htg, v = cool ? capC(w) : capH(w), dp = cool && isIP() ? 1 : 0, unit = cool ? uC() : uH();
    h += '<div class="ac-num">' + fmt(v, dp) + '<span>' + unit + '</span></div><p class="ac-when">' + esc(peakPhrase(cool ? g.cKey : g.hKey, cool ? g.time : g.hTime)) + '</p>';
    if (ref) {
      var rv = cool ? capC(ref.clg) : capH(ref.htg), d = v - rv, c0 = plantCost(kind, cool ? ref.clg : ref.htg), c1 = plantCost(kind, w);
      var dc = c0 != null && c1 != null ? c1 - c0 : null;
      h += Math.abs(d) < Math.pow(10, -dp) / 2 ? '<span class="dchip same">Same as ' + refName + '</span>' :
        '<span class="dchip ' + (d < 0 ? 'down' : 'up') + '">' + (d < 0 ? '▼ ' : '▲ ') + fmt(Math.abs(d), dp) + ' ' + unit +
        (dc != null && Math.round(dc) !== 0 ? ' · ' + (dc < 0 ? '−' : '+') + '$' + fmt(Math.abs(dc), 0) + ' vs ' : (d < 0 ? ' smaller' : ' bigger') + ' than ') + refName + '</span>';
    }
    h += plantLine(kind, g, S.sc);
    var c = plantCost(kind, w);
    h += '<p class="ac-cost">Equipment cost: ' + (c != null ? '<b>$' + fmt(c, 0) + '</b>' : '<span>add a rate on the left</span>') + '</p></div>';
    return h + '<div class="ac-right"><div class="ac-rt">Where it comes from</div>' + whereFrom(kind, g) + '</div>' + (cool ? '' : gainsLine(g)) + '</article>';
  }
  // Design condition per load: how extreme a design day to size for.
  function condPicker(kind) {
    var cool = kind === 'cooling';
    return '<div class="cond"><span class="cond-l" id="cond-' + kind + '">' + (cool ? 'Cooling' : 'Heating') + '</span>' +
      seg(cool ? 'coolPct' : 'heatPct', cool ? [['0.4', '0.4%'], ['1', '1%'], ['2', '2%']] : [['99.6', '99.6%'], ['99', '99%']], cool ? S.coolPct : S.heatPct)
        .replace('class="seg"', 'class="seg mini" role="group" aria-labelledby="cond-' + kind + '"') + '</div>';
  }
  // Compact copies of the two answer cards, pinned under the results header
  // once the full cards have scrolled away (shown by watchPeaks).
  function peaksPinned(g, ref, refName) {
    function one(kind) {
      var cool = kind === 'cooling', w = cool ? g.clg : g.htg, v = cool ? capC(w) : capH(w), dp = cool && isIP() ? 1 : 0, unit = cool ? uC() : uH();
      var chip = '';
      if (ref) {
        var d = v - (cool ? capC(ref.clg) : capH(ref.htg));
        var c0 = plantCost(kind, cool ? ref.clg : ref.htg), c1 = plantCost(kind, w), dc = c0 != null && c1 != null ? c1 - c0 : null;
        chip = Math.abs(d) < Math.pow(10, -dp) / 2 ? '' : '<span class="dchip ' + (d < 0 ? 'down' : 'up') + '">' + (d < 0 ? '▼ ' : '▲ ') + fmt(Math.abs(d), dp) +
          ' (' + pctChange(w, cool ? ref.clg : ref.htg) + ')' + (dc != null && Math.round(dc) !== 0 ? ' · ' + (dc < 0 ? '−' : '+') + '$' + fmt(Math.abs(dc), 0) : '') + ' vs ' + refName + '</span>';
      }
      var bd = groupedBreakdown(kind, g), bar = '';
      if (bd) {
        var gross = bd.parts.reduce(function (t, x) { return t + x.w; }, 0);
        bar = '<div class="stack thin">' + bd.parts.map(function (x) {
          return '<span style="width:' + (x.w / gross * 100) + '%;background:' + x.shade + '" title="' + esc(x.label) + ' ' + fmt(x.w / gross * 100, 0) + '%"></span>'; }).join('') + '</div>';
      }
      return '<div class="pin ' + (cool ? 'cool' : 'heat') + '"><div class="pin-top"><span class="pin-l">' + (cool ? SNOW + 'Cooling' : FLAME + 'Heating') + '</span>' +
        '<span class="pin-n">' + fmt(v, dp) + '<em>' + unit + '</em></span>' + chip + '</div>' + bar + '</div>';
    }
    return '<div class="rp-pins" aria-hidden="true">' + one('cooling') + one('heating') + '</div>';
  }
  function factorsMissing() {
    var E = S.energy, ok = function (v) { return parseFloat(v) > 0; }, m = [];
    if (!ok(E.cop)) m.push('cooling COP');
    if (E.heatSource !== 'electric' && !ok(E.heatEff)) m.push(E.heatSource === 'gas' ? 'boiler efficiency' : 'heat pump COP');
    if (!ok(E.sfp)) m.push('fan power');
    if (!ok(E.efElec)) m.push('electricity carbon factor');
    if (E.heatSource === 'gas' && !ok(E.efGas)) m.push('gas carbon factor');
    return m;
  }
  function yearlyCard() {
    var engineOn = S.engine && S.engine.available, hash = scenarioHash(S.sc), missing = factorsMissing();
    var cur = S.annual && S.annual.hash === hash, run = S.annual && S.annual.run;
    var badge = !S.annual ? '<span class="badge-src none">Not run yet</span>' : cur ? '<span class="badge-src ep">EnergyPlus annual run</span>' :
      '<span class="badge-src stale">Out of date: your answers changed</span>';
    var h = '<section class="card r-card" id="yearly"><div class="r-head"><h2>Yearly energy &amp; carbon</h2>' + badge + '</div>' +
      '<p class="sub">A full-year EnergyPlus run on the location\'s typical-year weather: heating, cooling, fans, lighting and equipment.</p>' +
      '<details class="factors"' + (missing.length || S.open.factors ? ' open' : '') + ' id="factors"><summary>Your efficiency and carbon factors' +
      (missing.length ? ' <span class="schip">needed before running</span>' : ' <span class="schip ch">Added</span>') + '</summary>' + energyHtml() + '</details>';
    if (S.annualError) h += '<div class="note bad">' + esc(S.annualError) + '</div>';
    var btnLabel = S.annualRunning ? esc(S.engineMsg || 'Running a full year in EnergyPlus…') : (run ? 'Re-run full-year energy model' : 'Run full-year energy model');
    var btn = '<button type="button" class="btn" id="b-annual"' + (engineOn && !S.annualRunning && !missing.length ? '' : ' disabled') + '>' + btnLabel + '</button>' +
      (missing.length ? '<p class="sub">Needed before running: ' + esc(missing.join(', ')) + '.</p>' : '');
    if (!run) return h + '<div class="empty-state dashed"><p>Yearly energy needs a full-year simulation (a few seconds to a minute in your browser).</p>' + btn + '</div></section>';
    var f = annualFigures(run.annual), t = f.total;
    h += '<div class="tiles' + (cur ? '' : ' stale') + '">' +
      '<div class="tile-k"><span>Electricity</span><b>' + (t.elec != null ? fmt(t.elec, 0) : '–') + '</b><em>kWh/yr</em></div>' +
      (S.energy.heatSource === 'gas' ? '<div class="tile-k"><span>Gas</span><b>' + (t.therms != null ? fmt(t.therms, 0) : '–') + '</b><em>therms/yr</em></div>' : '') +
      '<div class="tile-k"><span>Carbon</span><b>' + (t.co2 != null ? fmt(t.co2 / 1000, 0) : '–') + '</b><em>t CO₂e/yr</em></div></div>';
    var months = f.months.map(function (mo) {
      var heat = S.energy.heatSource === 'gas' ? mo.gas_kwh : mo.heating_el;
      return {cool: mo.cooling_el != null ? mo.cooling_el : mo.cooling_th, heat: heat != null ? heat : mo.heating_th,
        other: (mo.lighting || 0) + (mo.equipment || 0) + (mo.fan || 0)};
    });
    h += stackedBars(months, [{key: 'cool', label: 'Cooling', color: 'var(--cool)'}, {key: 'heat', label: 'Heating', color: 'var(--heat)'},
      {key: 'other', label: 'Lights, equipment & fans', color: '#8A96A3'}], 'MWh per month');
    h += '<p class="sub">Not included: hot water, elevators, process loads. No economizer is modelled, so cooling in mild weather is an upper bound. ' +
      'Typical-year weather, not a forecast.</p><div class="actions">' + btn + '</div></section>';
    return h;
  }
  function annualTable() {
    var run = S.annual && S.annual.run;
    if (!run) return '';
    var t = annualFigures(run.annual).total;
    var rows = [['Cooling delivered (coil)', t.cooling_th, t.cooling_el, 'electricity'],
      ['Heating delivered (coil)', t.heating_th, S.energy.heatSource === 'gas' ? t.gas_kwh : t.heating_el, S.energy.heatSource === 'gas' ? 'gas' : 'electricity'],
      ['Fans', null, t.fan, 'electricity'], ['Lighting', null, t.lighting, 'electricity'], ['Equipment', null, t.equipment, 'electricity']];
    return '<div class="card"><h2>Yearly energy by end use</h2><div class="scroll-x"><table class="t"><thead><tr><th>End use</th><th>Load (MWh)</th><th>Site energy (MWh)</th><th>Fuel</th></tr></thead><tbody>' +
      rows.map(function (r) { return '<tr><td>' + r[0] + '</td><td class="num">' + (r[1] != null ? fmt(r[1] / 1000, 1) : '') + '</td><td class="num">' + (r[2] != null ? fmt(r[2] / 1000, 1) : '–') + '</td><td>' + r[3] + '</td></tr>'; }).join('') +
      '</tbody></table></div><p class="sub">' + esc(run.station.weather_file) + ' · ' + fmt(S.sc.occ_days_per_week, 0) + ' occupied days a week. Fan energy follows the airflow the loads need (a variable-volume fan).</p></div>';
  }
  function rightPane() {
    if (S.setupDone && mixEmpty()) return '<div class="wrap rp"><div class="rp-head"><h2 class="rp-title">Results</h2></div>' +
      '<div class="empty-results">Add the uses in this building in the Program split above. Peaks appear once there is at least one.</div></div>';
    if (!S.setupDone) return '<div class="wrap rp"><div class="rp-head"><h2 class="rp-title">Results</h2></div>' +
      '<div class="empty-results">Peaks appear here once the four entries above are filled in: location, floor area, floors and building type.</div></div>';
    var res = currentResult(), g = res.source === 'none' ? null : governed(res, S.sc);
    var b = null;
    if (S.baseline) { var bRes = resultFor(S.baseline.sc, S.baseline.ep); b = bRes.source === 'none' ? null : governed(bRes, S.baseline.sc); }
    var ref = b, refName = 'your baseline';
    if (!ref && g && g.source === 'surrogate' && !S.mix) { ref = typicalResult(); refName = 'typical'; }
    var m = SUR[modelKeyFor(S.type, S.station)], ho = m && m.holdout, engineOn = S.engine && S.engine.available, ep = g && g.source === 'energyplus';
    var nUse = res.mixed ? res.parts.length : 1, runs = nUse > 1 ? ' · ' + nUse + ' runs' : '';
    if (res.mixed) ho = res.worstHoldout != null ? {worst_governing_p95_pct: res.worstHoldout} : null;
    var h = '<div class="wrap rp"><div class="rp-head"><h2 class="rp-title">Results</h2>' +
      (g ? '<span class="badge-src ' + (ep ? 'ep' : (g.failed ? 'ind' : 'sur')) + '">' + (ep ? 'Full simulation · EnergyPlus' + runs : g.failed ? srcText(g) :
        'Instant estimate' + (standinOf(S.station) ? ' · stand-in' : '') + (res.mixed ? ' · ' + nUse + ' models' : '') +
        (ho && ho.worst_governing_p95_pct != null ? ' · within ~' + fmt(Math.ceil(ho.worst_governing_p95_pct), 0) + '%' : '')) + '</span>' : '<span class="badge-src none">No instant estimate</span>') +
      '<span class="ws-sp"></span>' +
      '<button type="button" class="btn' + (g && g.failed && !ep ? ' primary' : '') + '" id="b-run"' + (engineOn && !S.running ? '' : ' disabled') + '>' +
      (S.running ? esc(S.engineMsg || 'Running EnergyPlus…') : (ep ? 'Re-run full simulation' : g && g.failed ? 'Confirm with EnergyPlus · ~' + 4 * nUse + ' sec' :
        'Run full simulation · ~' + 4 * nUse + ' sec')) + runs + '</button>' +
      (g ? peaksPinned(g, ref, refName) : '') + '</div>';
    if (!engineOn) h += '<p class="sub">' + esc((S.engine && S.engine.reason) || '') + '</p>';
    if (S.runError) h += '<div class="note bad">' + esc(S.runError) + '</div>';
    if (g) {
      if (g.source === 'surrogate') h += standinNote(S.station) + (res.mixed ? mixedNotes(res) : surrogateNotes(res, g));
      else if (res.mixed) h += '<div class="note info">One EnergyPlus run per use, each as the whole building; the runs are weighted by share and added hour by hour on every design day, so these are the building\'s coincident peaks.</div>';
      if (g.source === 'energyplus') h += crossCheckHtml(res);
      if (g.cf !== 1 || g.hf !== 1) h += '<div class="note info">Includes sizing factors: cooling ×' + fmt(g.cf, 2) + ', heating ×' + fmt(g.hf, 2) + '.</div>';
      if (b && b.source !== g.source) h += '<div class="note warn">Your baseline and these results come from different sources (' + b.source + ' vs ' + g.source + '). Compare like with like before quoting the difference.</div>';
    } else h += '<div class="note warn">' + (res.mixUse ? '<b>' + esc(typeLabel(res.mixUse)) + ':</b> ' : '') + noResultHtml(res) + (S.baseline && engineOn ? '<p class="sub">The comparison with your baseline appears once this scenario has a result.</p>' : '') + '</div>';
    // Each section sits in a row with a brief explanation beside it (below it when the pane is narrow).
    function row(main, title, text) {
      return '<div class="rrow"><div class="rrow-main">' + main + '</div><aside class="rrow-note"><h3>' + esc(title) + '</h3>' + text + '</aside></div>';
    }
    h += row(answerCardV3('cooling', g, ref, refName) + answerCardV3('heating', g, ref, refName), 'Equipment needed',
      '<p>The most cooling or heating the building needs in any one hour on an extreme design day. The equipment is sized for it.</p>' +
      '<p><b>Ton:</b> 12,000 Btu/h (3.517 kW) of cooling. <b>MBH:</b> 1,000 Btu/h (0.293 kW) of heating.</p>' +
      '<p><b>Where it comes from</b> splits each peak by source at the hour the building peaks.</p>' +
      '<p>These are space loads. Add fan heat, reheat and distribution losses under <b>System allowances</b> on the left to see the load <b>at the plant</b>.</p>');
    if (S.mix && g) h += row(mixUsesCard(res, g), 'Each use',
      '<p>Each use\'s share of the building peak, and where its part of the load comes from.</p>' +
      '<p>Walls, roof, windows and air leaks belong to the shared building, so they hardly change with the split; people, lighting, equipment and fresh air are what each use brings.</p>');
    if (S.mix) {
      h += row(mixSensitivityCard(), 'Top 5 measures',
        '<p>Each input moved, on its own, to the end of its realistic range that lowers the building\'s peak, with every use\'s load added up as in the result above.</p>' +
        '<p><b>Whole building</b> inputs (walls, windows, shape, air leaks) change every use. Inputs that belong to a use (people, lighting, equipment, setpoints, fresh air, heat recovery) change that use only and carry its name.</p>' +
        '<p>Savings don\'t simply add up when combined. <b>Apply</b> sets the change on the left, on that use\'s tab.</p>' +
        '<p>Window area stays at or above ' + fmt(wwrFloorNow() * 100, 0) + '% of the wall, the goal finder\'s minimum (change it there, on a single-use building).</p>');
      if (g) h += row(optimizerCard(g), 'Set a goal',
        '<p>Enter how much smaller you want each peak. The tool searches combinations of changes in every use\'s trained model, added up by share as in the result above, and suggests a plan.</p>' +
        '<p><b>Whole building</b> changes (walls, windows, shape, air leaks) apply to every use; a use\'s own changes (lighting, setpoints, fresh air, heat recovery) carry its name.</p>' +
        '<p>Choose which inputs the tool may change, and how far, under <b>For engineers: levers and ranges</b>. Add costs there to get a lowest-cost plan.</p>' +
        '<p><b>Apply plan</b> sets every change on its use; then Run full simulation to check it in EnergyPlus.</p>');
      h += row('<div class="card"><h2>Plant cost and yearly energy</h2><p class="sub">Plant cost and yearly energy work on one use for now. ' +
        'Choose a single building type in the setup bar to use them.</p></div>', 'One use for now', '<p>These need a yearly model of the whole mix, which is the next step.</p>');
      return h + (S.adv ? engCard(res, g, b, ep) : '') + '</div>';
    }
    h += row(sensitivityCard('list'), 'Top 5 measures',
      '<p>Each input moved, on its own, to the end of its realistic range that lowers the peak. Savings don\'t simply add up when combined.</p>' +
      '<p>Window area stays at or above ' + fmt(wwrFloorNow() * 100, 0) + '% of the wall, the minimum set in <b>Set a goal</b> (levers and ranges).</p>' +
      '<p>Numbers are coloured by group: lighting, internal loads (people and equipment), HVAC (setpoints, heat recovery), ventilation & infiltration, and envelope split into conduction (insulation, glazing U, shape) and solar (SHGC, shading, orientation). Window area counts as solar for cooling and conduction for heating.</p>' +
      '<p><b>Apply</b> sets the change on the left.</p>');
    if (g) h += row(optimizerCard(g), 'Set a goal',
      '<p>Enter how much smaller you want each peak. The tool searches combinations of changes in the trained model and suggests a plan.</p>' +
      '<p><b>Fewest changes</b> touches as few inputs as possible; <b>smallest overall change</b> moves them as little as possible in total, ' +
      'sometimes by changing more of them. When both give the same plan, they show as one.</p>' +
      '<p>Choose which inputs the tool may change, and how far, under <b>For engineers: levers and ranges</b> in this card. Add costs there to get a lowest-cost plan.</p>' +
      '<p><b>Apply plan</b> sets them on the left; then Run full simulation to check it in EnergyPlus.</p>');
    h += row(yearlyCard(), 'Yearly energy & carbon',
      '<p>A full-year EnergyPlus run on the location\'s typical-year weather.</p>' +
      '<p>Your efficiencies and carbon factors turn the heating and cooling into fuel and carbon; the tool has none built in.</p>');
    if (S.adv) h += engCard(res, g, b, ep);
    return h + '</div>';
  }
  function engCard(res, g, b, ep) {
    var h = '<div class="rrow"><div class="rrow-main"><details class="card eng" id="eng" open><summary><h2>For engineers: detailed data</h2>' +
      '<span class="sub">Design conditions, airflow, outdoor-air loads, every design day, profiles, zone sizing, defaults, the two-sided sensitivity chart, yearly end uses and downloads.</span></summary>' +
      '<div class="cond-row"><span class="cond-t">Design condition</span>' + condPicker('cooling') + condPicker('heating') + '</div>' +
      '<p class="sub">How extreme a design day the equipment is sized for. Applies to every result on this page.</p>';
    if (g) {
      h += '<div class="card"><h2>Peak load detail</h2><p class="sub">Selected condition: cooling ' + S.coolPct + '%, heating ' + S.heatPct + '%.</p>' + detailKpis(g, b) + compareTable(g, b) + '</div>';
      h += designDayCard(g, b);
      if (ep && !res.mixed) h += energyplusCard(res, g);
    }
    h += (S.mix ? '' : sensitivityCard('tech') + annualTable()) + designConditionsCard() + assumptionsCard() + '</details></div>' +
      '<aside class="rrow-note"><h3>For engineers</h3><p>The design condition (how extreme a design day to size for), airflow, ventilation loads, every design day, ' +
      'zone sizing, defaults still to be verified, and IDF and results downloads.</p></aside></div>';
    return h;
  }
  function mixedNotes(res) {
    var h = '';
    if (res.failed) h += '<div class="note warn">Indicative estimate: the model for ' + esc(typeLabel(res.failed.type || '') || 'one use') +
      ' here is less accurate than the ' + fmt(res.failed.limit, 0) + '% limit (95% of its tested peaks within ' + fmt(res.failed.worst, 1) + '%). Run the full simulation for design numbers.</div>';
    return h + '<div class="note info">Instant estimate: one trained model per use, each as the whole building, weighted by share on every design day' +
      (res.worstHoldout != null ? '. The least accurate of them was within ' + fmt(res.worstHoldout, 1) + '% on its independent test' : '') +
      '. Run the full simulation to add the uses hour by hour in EnergyPlus.</div>';
  }
  // Each use's share of the peak, and its own breakdown (S.mixFilt: 'all' or a use index).
  function mixUsesCard(res, g) {
    var f = S.mixFilt == null ? 'all' : S.mixFilt;
    if (f !== 'all' && !res.parts[f]) f = 'all';
    function bar(kind) {
      var blk = kind === 'cooling' ? g.cBlock : g.hBlock, fac = kind === 'cooling' ? g.cf : g.hf, conv = kind === 'cooling' ? capC : capH;
      var vals = (blk && blk.uses) || [], tot = vals.reduce(function (a, v) { return a + v; }, 0) || 1, dp = kind === 'cooling' && isIP() ? 1 : 0;
      return '<div class="mu-bar" role="img" aria-label="' + (kind === 'cooling' ? 'Cooling' : 'Heating') + ' by use: ' + res.parts.map(function (p, i) {
        return shortLabel(p.u.type) + ' ' + fmt(conv(vals[i] * fac), dp); }).join(', ') + '">' + res.parts.map(function (p, i) {
        var pct = vals[i] / tot * 100;
        return '<span style="flex:' + Math.max(vals[i], 0.001) + ' 1 0;background:' + USE_COLORS[p.i % USE_COLORS.length] + '">' +
          (pct >= 12 ? esc(shortLabel(p.u.type)) + ' ' + fmt(conv(vals[i] * fac), dp) : '') + '</span>';
      }).join('') + '</div>';
    }
    var h = '<div class="card mu"><h2>Each use\'s share of the peak</h2><span class="mu-t">' + SNOW + 'Cooling, ' + uC() + '</span>' + bar('cooling') +
      '<span class="mu-t">' + FLAME + 'Heating, ' + uH() + '</span>' + bar('heating');
    h += '<h3>Where the peak comes from</h3><div class="seg" role="group" aria-label="Show">' + [['all', 'Whole building']].concat(res.parts.map(function (p, i) { return [i, shortLabel(p.u.type)]; })).map(function (o) {
      var on = String(o[0]) === String(f);
      return '<button type="button" data-mixfilt="' + o[0] + '" aria-pressed="' + on + '"' + (on ? ' class="on"' : '') + '>' + esc(o[1]) + '</button>';
    }).join('') + '</div>';
    var gg = g, note = 'The whole building at this split.';
    if (f !== 'all') {
      var p = res.parts[f]; gg = governed(p.res, p.sc);
      note = esc(typeLabel(p.u.type)) + ' as the whole building (' + fmt(capC(gg.clg), isIP() ? 1 : 0) + ' ' + uC() + ', ' + fmt(capH(gg.htg), 0) + ' ' + uH() +
        '); at ' + fmt(p.u.share, 1) + '% of the floor area it contributes its share of each part.';
    }
    h += '<p class="sub">' + note + '</p><div class="mu-wf"><div><span class="mu-t">' + SNOW + 'Cooling</span>' + whereFrom('cooling', gg) + '</div><div><span class="mu-t">' + FLAME + 'Heating</span>' + whereFrom('heating', gg) + '</div></div>';
    return h + '</div>';
  }
  function refreshRight() {
    var po = document.getElementById('pane-out');
    if (po) { var y = po.scrollTop; po.innerHTML = rightPane(); po.scrollTop = y; }
    var tl = document.getElementById('tab-results');
    if (tl) tl.textContent = tabLabel();
    baseButtons();
    watchPeaks();
  }
  // The results header stays at the top of the pane; once the answer cards
  // have scrolled away it also shows the two peaks, so they stay in view.
  function watchPeaks() {
    var head = document.querySelector('.rp-head'), card = document.querySelector('.acard.cool');
    if (!head || !card) return;
    // Pin as soon as the cooling card (the first) has passed under the header,
    // so both peaks are in view before the reader reaches the next section.
    head.classList.toggle('stuck', card.getBoundingClientRect().bottom < head.getBoundingClientRect().bottom + 8);
  }

  function refreshInputs() {
    syncInfiltration();
    SECTIONS.concat([SYS_SEC, COST_SEC]).forEach(function (sec) { var st = sectionStatus(sec); setStatus(sec.id, st); });
    Object.keys(S.custom).forEach(function (k) {
      var cv = document.getElementById('cv-' + k);
      if (cv && S.custom[k]) cv.textContent = presetValue(k, S.sc[k]);
    });
    var sk = document.getElementById('wwr-sketch');
    if (sk) sk.innerHTML = wwrSketch();
    clearTimeout(S.liveTimer);
    S.liveTimer = setTimeout(refreshRight, 150);
  }
  function setStatus(id, st) {
    [].forEach.call(document.querySelectorAll('[data-status="' + id + '"]'), function (el) {
      el.textContent = st.t; el.classList.toggle('ch', st.ch);
    });
  }

  // "Your building so far": both peaks, the change against typical values
  // (the type's defaults at the same size and shape), and where each load
  // comes from as a stacked bar.
  function typicalResult() {
    var typ = JSON.parse(JSON.stringify(S.defaults));
    // Size is the project's; shape and rotation are design choices with a
    // Typical of their own, so the comparison shows their effect too.
    ['gfa_m2', 'n_floors'].forEach(function (k) { typ[k] = S.sc[k]; });
    typ.station = S.station;
    var r = resultFor(typ, null);
    return r.source === 'none' ? null : governed(r, typ);
  }
  function sliceTotals(kind, g) {
    var groups = g.result.groups && g.result.groups[kind];
    if (!groups) return null;
    var rows = breakdownRows(groups, kind === 'cooling' ? g.cBlock : g.hBlock, kind === 'cooling' ? g.cf : g.hf), acc = {};
    rows.forEach(function (r) { var k = SLICE_OF[r.key] || 'other'; acc[k] = (acc[k] || 0) + r.w; });
    return acc;
  }
  // ── Results view ────────────────────────────────────────────────────────
  // The peak design day in plain words, with the hour when a full run gave it.
  function busyPhrase(key, time) {
    var p = (key || '').split('_'), s;
    if (p[0] === 'htg') s = 'the coldest winter day (' + p[1] + '% heating design day)';
    else if (p[1] === 'db') s = 'the hottest summer day (' + p[2] + '% dry-bulb design day)';
    else s = 'a very humid summer day (' + p[2] + '% dew-point design day)';
    if (time && /^\d{1,2}:\d{2}/.test(time)) {
      var hh = Math.round(+time.split(':')[0] + (+time.split(':')[1]) / 60) % 24;
      s += ', around ' + (hh === 0 ? 'midnight' : hh === 12 ? 'noon' : (hh % 12) + (hh < 12 ? ' am' : ' pm'));
    }
    return s;
  }
  // A one-page report of the current results (HTML, opens in any browser).
  function reportHtml() {
    var res = resultFor(S.sc, S.ep), g = res.source === 'none' ? null : governed(res, S.sc), st = stationById(S.station);
    if (!g) return null;
    var changed = [];
    GROUPS.forEach(function (gr) { gr.fields.forEach(function (f) {
      if (isChanged(f[0], f[2])) changed.push('<li>' + esc(f[1]) + ': ' + esc(String(toDisp(f[2], S.defaults[f[0]]))) + ' → ' + esc(String(toDisp(f[2], S.sc[f[0]]))) +
        (unitLabel(f[2]) ? ' ' + esc(unitLabel(f[2])) : '') + '</li>');
    }); });
    function shares(kind) {
      var acc = sliceTotals(kind, g); if (!acc) return '<p>Not available for this result.</p>';
      var pos = SLICE_ORDER.filter(function (k) { return acc[k] > 0; }), gross = pos.reduce(function (t, k) { return t + acc[k]; }, 0);
      return '<ul>' + pos.sort(function (a, c) { return acc[c] - acc[a]; }).map(function (k) { return '<li>' + esc(SLICE_LABEL[k]) + ': ' + fmt(acc[k] / gross * 100, 0) + '%</li>'; }).join('') + '</ul>';
    }
    return '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Peak load report</title><style>body{font:15px/1.5 system-ui,sans-serif;max-width:760px;margin:32px auto;padding:0 16px;color:#15202B}' +
      'h1{font-size:26px}h2{font-size:18px;margin-top:24px}.big{font-size:28px;font-weight:800}</style></head><body>' +
      '<h1>Peak heating and cooling: ' + esc(D.archetypes.types[S.type].label) + '</h1><p>' + esc(st.label) + ' (climate zone ' + esc(st.climate_zone_stat) + ') · ' +
      area(S.sc.gfa_m2) + ' on ' + fmt(S.sc.n_floors, 0) + ' floors · ' + new Date().toISOString().slice(0, 10) + '</p>' +
      '<p><b>Source:</b> ' + (g.source === 'energyplus' ? 'Full simulation (EnergyPlus ' + esc((S.ep.run.engine || {}).version || '') + ')' : (g.failed ? 'Indicative estimate (model trained on EnergyPlus runs; tested error ' + fmt(g.failed.worst, 1) + '% at the 95th percentile, above the ' + fmt(g.failed.limit, 0) + '% limit)' : 'Instant estimate (model trained on EnergyPlus runs)')) +
      '. Design condition: cooling ' + S.coolPct + '%, heating ' + S.heatPct + '%. Validation-stage tool.</p>' +
      '<h2>Cooling</h2><p class="big">' + fmt(capC(g.clg), isIP() ? 1 : 0) + ' ' + uC() + '</p><p>Busiest moment: ' + esc(busyPhrase(g.cKey, g.time)) + '.</p>' + shares('cooling') +
      '<h2>Heating</h2><p class="big">' + fmt(capH(g.htg), 0) + ' ' + uH() + '</p><p>Busiest moment: ' + esc(busyPhrase(g.hKey, g.hTime)) + '.</p>' + shares('heating') +
      '<h2>Answers changed from typical values</h2>' + (changed.length ? '<ul>' + changed.join('') + '</ul>' : '<p>None: typical values for this type and location.</p>') +
      '</body></html>';
  }

  // Apply suggestions to the left pane: set the inputs, open the section of
  // the first one, scroll it into view and flash the changed questions.
  function questionKey(k) {
    return k === 'oa_multiplier' ? (ventMethod() === 'ach' ? 'oa_ach' : 'oa_per_person_ls') : k;
  }
  function sectionOf(qk) {
    for (var i = 0; i < SECTIONS.length; i++) {
      if (sectionQs(SECTIONS[i]).some(function (q) { return q.k === qk; })) return SECTIONS[i].id;
    }
    return 'advanced';
  }
  function applyChanges(list) {
    var keys = [];
    list.forEach(function (c) { if (c.key === 'infiltration_ach') S.infFacade = null; S.sc = sweepScenario(S.sc, S.defaults, c.key, c.v); keys.push(questionKey(c.key)); });
    if (!keys.length) return;
    var sec = sectionOf(keys[0]);
    if (sec === 'advanced') S.open.advanced = true; else S.openSec = sec;
    S.rebuild = true; render();
    var first = null;
    keys.forEach(function (k) {
      var el = document.getElementById('q-' + k) || (document.getElementById('f-' + k) || {}).parentNode;
      if (!el || !el.classList) return;
      first = first || el;
      el.classList.add('flash');
      setTimeout(function () { el.classList.remove('flash'); }, 1500);
    });
    var pin = document.getElementById('pane-in');
    if (first && pin && getComputedStyle(pin).display !== 'none') {
      var top = pin.scrollTop + first.getBoundingClientRect().top - pin.getBoundingClientRect().top - 80;
      pin.scrollTo({top: Math.max(0, top), behavior: 'smooth'});
    }
  }

  // ── Actions ─────────────────────────────────────────────────────────────
  function download(name, text, type) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], {type: type}));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  // Every EnergyPlus run happens in this browser (ep-browser.js). Progress
  // messages (first-run downloads, running) show on the busy button.
  function engineRun(body) {
    return window.EPBrowser.run(body, function (msg) { S.engineMsg = msg; renderResults(); })
      .then(function (run) { S.engineMsg = null; return run; }, function (e) { S.engineMsg = null; throw e; });
  }

  function runEnergyPlus() {
    if (S.mix) return runEnergyPlusMix();
    S.running = true; S.runError = null; render();
    var sc = JSON.parse(JSON.stringify(S.sc)), hash = scenarioHash(sc);
    engineRun(engineInput(sc))
      .then(function (run) {
        S.running = false;
        if (!run.ok) { S.runError = 'EnergyPlus run failed: ' + (run.error || 'unknown error'); }
        else S.ep = {hash: hash, run: run};
        render();
      })
      .catch(function (e) { S.running = false; S.runError = 'EnergyPlus could not start in this browser: ' + e.message; render(); });
  }

  function runEnergyPlusMix() {
    S.running = true; S.runError = null; render();
    var scs = S.mix.uses.map(function (u, i) { return useScenario(i); });
    Promise.all(scs.map(function (sc) { return engineRun(engineInput(sc)); }))
      .then(function (runs) {
        S.running = false;
        var bad = runs.filter(function (r) { return !r.ok; })[0];
        if (bad) S.runError = 'EnergyPlus run failed: ' + (bad.error || 'unknown error');
        else runs.forEach(function (r, i) { S.mixEp[scs[i].type] = {hash: scenarioHash(scs[i]), run: r}; });
        render();
      })
      .catch(function (err) { S.running = false; S.runError = 'EnergyPlus could not start in this browser: ' + err.message; render(); });
  }

  function onInput(e) {
    var t = e.target;
    var shI = t.getAttribute && (t.getAttribute('data-share') || t.getAttribute('data-sharen'));
    if (shI != null && S.mix) {
      var shv = parseFloat(t.value);
      if (isNaN(shv)) return;
      S.dragging = true; setShare(+shI, shv); updateSplitDom(); S.rightOnly = true; renderView(); S.dragging = false;
      return;
    }
    if (t.id === 'f-inf-facade') {
      var fq = parseFloat(t.value);
      if (t.value === '' || isNaN(fq) || fq < 0) { t.classList.add('bad'); return; }
      t.classList.remove('bad');
      S.infFacade = isIP() ? fromIP('L/s-m2', fq) : fq;
      syncInfiltration(); save(); refreshInputs(); return;
    }
    var sy = t.id && t.id.match(/^f-sys-(\w+)$/);
    if (sy) {
      var sv = t.value;
      if (sy[1] === 'sfp') { S.energy.sfp = sv !== '' && !isNaN(parseFloat(sv)) && isIP() ? +fromIP('W/(L/s)', parseFloat(sv)).toFixed(6) : sv; }
      else S.sys[sy[1]] = sv;
      save(); refreshInputs(); return;
    }
    if (t.getAttribute && t.getAttribute('data-cb') === 'name') { var cbn = S.campus.list[+t.getAttribute('data-i')]; if (cbn) { cbn.name = t.value; save(); } return; }
    var cn = t.id && t.id.match(/^cmp-name-(\d)$/);
    if (cn) {
      var co = S.compare[+cn[1]];
      if (co) {
        co.name = t.value.trim() || 'Option ' + (+cn[1] + 1); save();
        [].forEach.call(document.querySelectorAll('[data-opt="' + cn[1] + '"]'), function (el) { el.textContent = co.name; });
      }
      return;
    }
    var en = t.id && t.id.match(/^f-e-(\w+)$/);
    if (en && en[1] !== 'heatSource') {
      var ev = t.value;
      if (en[1] === 'sfp' && isIP() && ev !== '' && !isNaN(parseFloat(ev))) ev = +fromIP('W/(L/s)', parseFloat(ev)).toFixed(6);
      S.energy[en[1]] = ev; save(); return;
    }
    var rate = t.id && t.id.match(/^f-rate-(cooling|heating)$/);
    if (rate) { S.rates[rate[1]][S.plant[rate[1]]] = rateFromDisp(rate[1], t.value); save(); refreshInputs(); return; }
    var k = t.getAttribute('data-k');
    if (!k) return;
    var spec = D.fields[k] || {}, unit = unitOf(k);
    var hintEl = function () {
      var el = document.querySelector('[data-src="' + k + '"]');
      if (el) el.innerHTML = srcHint(k, unit);
    };
    if (t.type === 'checkbox') { S.sc[k] = t.checked; hintEl(); render(); return; }
    if (t.value === '' && spec.nullable) { S.sc[k] = null; t.classList.remove('bad'); hintEl(); render(); return; }
    var v = parseFloat(t.value);
    if (!isNaN(v) && isIP() && UNITS[unit]) {
      // Typing back the shown default restores the exact SI default.
      var d0 = S.defaults[k];
      v = d0 != null && Math.abs(toDisp(unit, d0) - v) < 1e-9 ? d0 : +fromIP(unit, v).toFixed(6);
    }
    var ok = !isNaN(v) && (spec.min === undefined || (v >= spec.min - 1e-9 && v <= spec.max + 1e-9));
    t.classList.toggle('bad', !ok);
    if (!ok) return;
    S.sc[k] = spec.int ? Math.round(v) : v;
    var ip = document.querySelector('[data-ip="' + k + '"]');
    if (ip) ip.textContent = otherUnits(unit, v);
    hintEl();
    render();
  }

  function onChange(e) {
    var t = e.target;
    // Location boxes hold a label; the state keeps the station id.
    if (t.classList && t.classList.contains('loc-in')) {
      var lid = locationIdFor(t.value);
      t.classList.toggle('bad', !lid);
      if (!lid) {
        if (t.id === 's-station') { S.setup.station = ''; S.setup.locText = t.value; refreshTop(); }
        return;
      }
      if (t.id === 's-station') { S.setup.station = lid; if (setupValid(S.setup)) { applySetup(S.setupDone ? 'station' : null); render(); } else refreshTop(); return; }
      if (t.id === 'f-cp-station') { S.campus.station = lid; render(); return; }
      if (t.id === 'f-station') { S.station = lid; S.czOverride = null; S.ep = null; S.baseline = null; resetScenario(); renderInputs(); render(); return; }
    }
    var sk = {'s-station': 'station', 's-gfa': 'gfa', 's-floors': 'floors', 's-type': 'type'}[t.id];
    if (sk) {
      S.setup[sk] = t.value;
      if (setupValid(S.setup)) { applySetup(S.setupDone ? sk : null); render(); }
      else if (S.setupDone && (sk === 'gfa' || sk === 'floors')) { t.classList.add('bad'); }
      else refreshTop();
      return;
    }
    if (t.id === 's-add-use' && t.value && S.mix) { addUse(t.value); S.rebuild = true; render(); return; }
    if (t.getAttribute && (t.getAttribute('data-share') || t.getAttribute('data-sharen')) && S.mix) { S.rebuild = true; render(); return; }
    var cb = t.getAttribute && t.getAttribute('data-cb');
    if (cb && cb !== 'name') {
      var cbb = S.campus.list[+t.getAttribute('data-i')], cv = parseFloat(t.value);
      if (!cbb) return;
      if (cb === 'type') { cbb.type = t.value; cbb.sc = null; }
      else if (cb === 'gfa' && cv > 0) cbb.gfa_m2 = isIP() ? cv / C.FT2_PER_M2 : cv;
      else if (cb === 'floors' && cv >= 1) cbb.n_floors = Math.round(cv);
      render(); return;
    }
    if (t.id === 'f-cp-station') { S.campus.station = t.value; render(); return; }
    if (t.id && /^f-rate-/.test(t.id)) { save(); return; }
    if (t.id && /^f-e-(?!heatSource)/.test(t.id)) { render(); return; }
    if (t.id === 'f-type') { S.type = t.value; resetScenario(); S.ep = null; renderInputs(); render(); }
    else if (t.id === 'f-station') {
      S.station = t.value; S.czOverride = null; S.ep = null; S.baseline = null;
      resetScenario(); renderInputs(); render();
    } else if (t.id === 'f-cz') { S.czOverride = t.value || null; resetScenario(); renderInputs(); render(); }
    else if (t.id === 'f-sources') { S.showSources = t.checked; renderInputs(); render(); }
    else if (t.id === 'f-e-heatSource') { S.energy.heatSource = t.value; S.energy.heatEff = ''; renderInputs(); render(); }
    else if (t.id === 'f-plant-cooling' || t.id === 'f-plant-heating') {
      S.plant[t.id === 'f-plant-cooling' ? 'cooling' : 'heating'] = t.value; renderInputs(); render();
    }
  }

  function onClick(e) {
    var t = e.target.closest('button');
    if (!t) return;
    var sg = t.parentNode.getAttribute && t.parentNode.getAttribute('data-seg');
    if (sg) { S[sg] = t.getAttribute('data-v'); render(); return; }
    if (t.id === 'b-split' && S.mix) { S.mix.open = !S.mix.open; refreshTop(); save(); return; }
    if (t.getAttribute('data-use') != null && S.mix) { switchUse(+t.getAttribute('data-use')); render(); return; }
    if (t.getAttribute('data-use-del') != null && S.mix) { removeUse(+t.getAttribute('data-use-del')); S.mixFilt = 'all'; render(); return; }
    if (t.getAttribute('data-mixfilt') != null) { var mf = t.getAttribute('data-mixfilt'); S.mixFilt = mf === 'all' ? 'all' : +mf; S.rightOnly = true; renderView(); return; }
    if (t.id === 'b-adv') { S.adv = !S.adv; S.rebuild = true; render(); return; }
    if (t.getAttribute('data-tab')) { S.tab = t.getAttribute('data-tab'); render(); return; }
    if (t.getAttribute('data-type')) { S.type = t.getAttribute('data-type'); S.sc = null; resetScenario(); S.ep = null; S.baseline = null; render(); return; }
    if (t.getAttribute('data-apply-use') && S.mix) switchUse(+t.getAttribute('data-apply-use'));
    if (t.getAttribute('data-apply')) { applyChanges([{key: t.getAttribute('data-apply'), v: +t.getAttribute('data-apply-v')}]); return; }
    if (t.getAttribute('data-pk')) {
      var pk = t.getAttribute('data-pk'), pv = +t.getAttribute('data-pv');
      if (pk === 'infiltration_ach') S.infFacade = null;
      S.sc[pk] = (D.fields[pk] || {}).int ? Math.round(pv) : pv; S.custom[pk] = false; S.rebuild = true; render(); return;
    }
    if (t.getAttribute('data-custom')) {
      var ck = t.getAttribute('data-custom'); S.custom[ck] = true; S.rebuild = true; render();
      var box = document.getElementById('f-' + ck); if (box) box.focus(); return;
    }
    if (t.getAttribute('data-acc')) {
      var id = t.getAttribute('data-acc');
      S.openSec = S.openSec === id ? '' : id;
      [].forEach.call(document.querySelectorAll('.acc-sec'), function (sec) {
        var on = sec.id === 'sec-' + S.openSec;
        sec.classList.toggle('open', on);
        sec.querySelector('.acc-btn').setAttribute('aria-expanded', on);
        sec.querySelector('.acc-body').hidden = !on;
      });
      return;
    }
    if (t.getAttribute('data-wstab')) {
      S.wsTab = t.getAttribute('data-wstab');
      var ws = document.querySelector('.ws'); if (ws) ws.setAttribute('data-tab', S.wsTab);
      [].forEach.call(document.querySelectorAll('[data-wstab]'), function (b) { b.setAttribute('aria-selected', b.getAttribute('data-wstab') === S.wsTab); });
      return;
    }
    if (t.getAttribute('data-jump')) {
      var sec = document.getElementById(t.getAttribute('data-jump'));
      if (sec) { if (sec.tagName === 'DETAILS') sec.open = true; sec.scrollIntoView({behavior: 'smooth', block: 'start'}); }
      return;
    }
    if (t.getAttribute('data-cat')) { S.typeCat = t.getAttribute('data-cat'); render(); return; }
    if (t.id === 'b-help') { document.getElementById('help').showModal(); return; }
    if (t.id === 'b-help-close') { document.getElementById('help').close(); return; }
    if (t.getAttribute('data-units')) { S.units = t.getAttribute('data-units'); renderStatus(); renderInputs(); render(); return; }
    if (t.id === 'b-reset') { S.infFacade = null; S.sc = null; S.czOverride = null; S.custom = {}; resetScenario(); renderInputs(); render(); }
    else if (t.id === 'b-run') runEnergyPlus();
    else if (t.id === 'b-annual') runAnnual();
    else if (t.id === 'b-epsens') runEpSweep();
    else if (t.id === 'b-epmix') runEpSweepMix();
    else if (t.id === 'b-opt') { t.disabled = true; t.textContent = 'Searching…'; setTimeout(function () { runOptimizer(); render(); }, 20); }
    else if (t.getAttribute('data-opt-apply')) {
      var vals = S.opt.picks[t.getAttribute('data-opt-apply')];
      if (vals && S.mix && S.opt.result) {
        // Mixed use: whole-building changes go to the shared shell, a use's
        // changes to that use (its tab, or its stored inputs).
        syncActive();
        S.opt.result.levers.forEach(function (l) {
          var v = vals[l.key];
          if (v === undefined || Math.abs(v - l.v0) <= 1e-12) return;
          if (l.real === 'infiltration_ach') S.infFacade = null;
          if (l.use === null || l.use === S.mix.active) S.sc = sweepScenario(S.sc, l.use === null ? S.defaults : l.def, l.real, v);
          else if (S.mix.uses[l.use]) S.mix.uses[l.use].prog = progOf(sweepScenario(useScenario(l.use), l.def, l.real, v));
        });
        syncActive();
        S.opt.applied = {hash: optHash(), list: S.opt.lastList};
        S.custom = {}; S.rebuild = true; save(); render();
      } else if (vals) {
        var ch = Object.keys(vals).filter(function (k) { return Math.abs(vals[k] - leverValueNow(k)) > 1e-12; })
          .map(function (k) { return {key: k, v: vals[k]}; });
        // Record the applied plan before the page redraws, so the card shows
        // "Plan applied" straight away rather than "out of date".
        var after = S.sc;
        ch.forEach(function (c) { after = sweepScenario(after, S.defaults, c.key, c.v); });
        S.opt.applied = {hash: scenarioHash(after) + '|' + S.coolPct + '|' + S.heatPct, list: S.opt.lastList};
        applyChanges(ch);
      }
    }
    else if (t.id === 'b-base') {
      S.baseline = {sc: JSON.parse(JSON.stringify(S.sc)), ep: S.ep && S.ep.hash === scenarioHash(S.sc) ? S.ep : null,
        type: S.type, station: S.station, czOverride: S.czOverride};
      render();
      projectMsg('Baseline saved' + (S.baseline.ep ? ' with its EnergyPlus run' : '') + '. Change any input: results then show the difference from it.', false);
    } else if (t.id === 'b-clear') { S.baseline = null; render(); projectMsg('Baseline cleared.', false); }
    else if (t.id === 'b-cmp-save') cmpSave();
    else if (t.getAttribute('data-adia')) { var ak = t.getAttribute('data-adia'); S.sc[ak] = !S.sc[ak]; S.rebuild = true; render(); }
    else if (t.getAttribute('data-hide-measure')) { S.hiddenMeasures[t.getAttribute('data-hide-measure')] = true; save(); refreshRight(); }
    else if (t.id === 'b-show-measures') { S.hiddenMeasures = {}; save(); refreshRight(); }
    else if (t.id === 'b-cp-add') {
      var cd = C.defaults(D, S.type, zoneFor(campusStation())).scenario;
      S.campus.list.push({name: 'Building ' + (S.campus.list.length + 1), type: S.type, gfa_m2: cd.gfa_m2, n_floors: cd.n_floors, sc: null}); render();
    } else if (t.id === 'b-cp-addws') {
      if (!S.campus.list.length) S.campus.station = S.station;
      S.campus.list.push({name: D.archetypes.types[S.type].label + ' ' + (S.campus.list.length + 1), type: S.type, gfa_m2: S.sc.gfa_m2, n_floors: S.sc.n_floors,
        sc: S.station === campusStation() ? JSON.parse(JSON.stringify(S.sc)) : null}); render();
    } else if (t.getAttribute('data-cp-del')) { S.campus.list.splice(+t.getAttribute('data-cp-del'), 1); render(); }
    else if (t.id === 'b-cp-clear') { S.campus.list = []; S.campus.ep = {}; S.campus.error = null; render(); }
    else if (t.id === 'b-cp-run') campusRun();
    else if (t.getAttribute('data-cmp-open')) cmpOpen(+t.getAttribute('data-cmp-open'));
    else if (t.getAttribute('data-cmp-base-open')) cmpOpen(-1);
    else if (t.getAttribute('data-base-clear')) { S.baseline = null; render(); projectMsg('Baseline cleared.', false); }
    else if (t.getAttribute('data-cmp-del')) { S.compare.splice(+t.getAttribute('data-cmp-del'), 1); render(); }
    else if (t.id === 'b-cmp-clear') { S.compare = []; S.baseline = null; render(); }
    else if (t.id === 'b-cmp-all') { S.cmpAll = !S.cmpAll; render(); }
    else if (t.getAttribute('data-proj') === 'save') { download(projectName(), projectText(), 'application/json'); projectMsg('Project saved to your downloads. To continue later, choose Project, then Open a project file.', false); }
    else if (t.id === 'b-report' && S.mix) projectMsg('The downloadable report covers one use for now. Save the project from the Project menu to keep a mixed-use building.', true);
    else if (t.id === 'b-report') { var rh = reportHtml(); if (rh) download('peak-load-report-' + S.type + '-' + S.station + '.html', rh, 'text/html'); }
    else if (t.id === 'b-dl-idf' && S.ep) download('peak-load-' + S.type + '-' + S.station + '.idf', S.ep.run.idf || '', 'text/plain');
    else if (t.id === 'b-dl-json' && S.ep) {
      var copy = JSON.parse(JSON.stringify(S.ep.run)); delete copy.idf;
      download('peak-load-' + S.type + '-' + S.station + '.json', JSON.stringify(copy, null, 1), 'application/json');
    }
  }

  // ── Boot ────────────────────────────────────────────────────────────────
  if (!restore()) resetScenario();
  // A host that can't run the in-browser engine (e.g. a preview that blocks
  // its downloads) sets window.LOADS_ENGINE_OFF to the reason to show.
  S.engine = window.LOADS_ENGINE_OFF ? {available: false, reason: window.LOADS_ENGINE_OFF}
    : window.EPBrowser && window.EPBrowser.supported()
    ? {available: true, version: window.EPBrowser.version, where: 'browser'}
    : {available: false, reason: 'EnergyPlus runs in the browser and needs a current Chrome, Edge, Firefox or Safari.'};
  // Views are rebuilt on every route, so listen on the document.
  locationList();
  document.addEventListener('input', function (e) { onInput(e); onOptInput(e); });
  document.addEventListener('change', function (e) {
    if (e.target.getAttribute && e.target.getAttribute('data-proj') === 'open') {
      var pd = e.target.closest('.proj-menu'); if (pd) pd.open = false;
      openProject(e.target.files && e.target.files[0]); e.target.value = ''; return;
    }
    onChange(e); onOptInput(e);
  });
  document.addEventListener('toggle', function (e) {
    var g = e.target.getAttribute && e.target.getAttribute('data-g');
    if (g) S.open[g] = e.target.open;
    if (e.target.id === 'sec-advanced') S.open.advanced = e.target.open;
    if (e.target.id === 'eng') S.open.eng = e.target.open;
    if (e.target.id === 'factors') S.open.factors = e.target.open;
    if (e.target.id === 'opt-levers') S.opt.showLevers = e.target.open;
    if (e.target.id === 'tech-view') S.techView = e.target.open;
  }, true);
  document.addEventListener('click', function (e) {
    var pm = e.target.closest && e.target.closest('.proj-menu');
    [].forEach.call(document.querySelectorAll('.proj-menu[open]'), function (d) {
      if (d !== pm || e.target.closest('button.proj-item')) d.open = false;
    });
    var a = e.target.closest && e.target.closest('a[data-scroll]');
    if (a) { try { sessionStorage.setItem('scrollTo', a.getAttribute('data-scroll')); } catch (x) { /* no storage */ }
      if (location.hash === a.getAttribute('href')) { e.preventDefault(); route(); } }
    onClick(e);
  });
  window.addEventListener('hashchange', route);
  // Results pane scrolls on its own on desktop, with the page on a phone.
  document.addEventListener('scroll', function () { watchPeaks(); }, true);
  window.addEventListener('resize', function () { watchPeaks(); });
  // Optimizer inputs live in the results panel: store them without
  // re-rendering, so typing keeps focus; the search runs on "Find options".
  function onOptInput(e) {
    var t = e.target, o = S.opt, k;
    if (!t.getAttribute) return;
    if (t.id === 'f-opt-clg') o.clg = t.value;
    else if (t.id === 'f-opt-htg') o.htg = t.value;
    else if ((k = t.getAttribute('data-opt-on'))) (o.levers[k] = o.levers[k] || {}).on = t.checked;
    else if ((k = t.getAttribute('data-opt-lo'))) (o.levers[k] = o.levers[k] || {}).lo = leverFromDisp(k.split('|').pop(), t.value);
    else if ((k = t.getAttribute('data-opt-hi'))) (o.levers[k] = o.levers[k] || {}).hi = leverFromDisp(k.split('|').pop(), t.value);
    else if ((k = t.getAttribute('data-opt-cost'))) {
      var cv = parseFloat(t.value), lu = UNITS[unitOf(k.split('|').pop())];
      (o.levers[k] = o.levers[k] || {}).cost = isNaN(cv) ? '' : (isIP() && lu ? cv * lu.k : cv);   // stored per SI unit
    }
  }
  route();
})();
