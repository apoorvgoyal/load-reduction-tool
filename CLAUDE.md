# CLAUDE.md

Peak Load Tool: heating/cooling design loads on ASHRAE design days, calculated with EnergyPlus (`engine/`), served by a small server to a vanilla-JS page (`web/`). `server.py` (Python stdlib, the default) and `server.js` (Node) are equivalent; keep their endpoints and behaviour in sync. See `README.md` for the methodology and limitations.

The page runs EnergyPlus in the browser (`web/ep-browser.js`): `engine/run_scenario.py` `prepare`/`assemble` under Pyodide, EnergyPlus 25.2 as WebAssembly (`@idfkit/engine`). Native runs (`run_scenario.run`, `batch.py`, `POST /api/run`) share `prepare`/`assemble`, so keep model building and result assembly in those two functions. Whatever `run_scenario.py` imports must be listed by `engine/web_files.py` (the browser fetches only those files) and must work under Pyodide (no subprocesses or network at import time). After changing model building or results parsing, re-check browser vs native parity on a few cases (README, Quick start).

## Setup

- **Python 3.9+** for the engine and the default server (`server.py`). Standard library only.
- **Node 18+** only for `server.js` and the parity tests. No npm packages.
- **EnergyPlus 24.x/25.x** for native runs (command line, `batch.py` training, `POST /api/run`): on `PATH` as `energyplus`, or set `ENERGYPLUS_EXE=/path/to/energyplus`. The IDF `Version` is taken from `energyplus --version`. The page itself needs no EnergyPlus install (it runs 25.2 in the browser).
- **Optional:**
  - `numpy`: surrogate fitting (`engine/fit_surrogate.py`) and its tests.
  - `openstudio`: IDD validation tests.
  - `node`: Python/JS parity tests.

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install numpy openstudio        # openstudio wheel is ~80 MB; it bundles the EnergyPlus IDD, not the engine
python3 server.py --no-browser      # http://localhost:3100  (PORT, ENERGYPLUS_EXE, LOADS_MAX_CONCURRENT, LOADS_EPLUS_TIMEOUT)
node server.js                      # same, Node edition (also reads LOADS_PYTHON)
```

## Tests

Run from the repo root:

```bash
python3 -m unittest discover -s engine/tests -t engine
```

- Without `openstudio`, the IDD validation tests are **skipped**; without `numpy` or `node`, the surrogate and parity tests are skipped. Install all three before declaring a change to `engine/lib/idf.py`, `engine/lib/features.py`, `web/core.js` or `engine/archetypes.json` done. "OK (skipped=N)" is not a pass for those files.
- **No EnergyPlus needed for tests.** `engine/tests/fake_energyplus.py` stands in for the executable in the pipeline tests and writes placeholder numbers. Never present its output as results.
- **Real-engine smoke test**, when EnergyPlus is installed:
  ```bash
  echo '{"type":"office","station":"chicago","gfa_m2":10000,"n_floors":4}' | python3 engine/run_scenario.py - | python3 -m json.tool | head -40
  ```
  Check that `messages.severe` is 0 and `messages.fatal` is empty. Add `--keep DIR` to inspect `eplusout.err`.
- **UI check:** `node --check web/app.js && node --check web/core.js && node --check web/ep-browser.js && node --check server.js`, then load the page via `python3 server.py`, open `#workspace` and click **Run full simulation** (runs in the browser). It must work at 390 px width without horizontal scroll.

## Regenerated files (don't hand-edit)

- `web/data/loads-data.js`: rerun `python3 engine/build_data.py` after editing `engine/stations.json`, `engine/archetypes.json`, `engine/variables.json` or `engine/lib/scenario.py` (FIELDS).
- `web/data/loads-surrogate.js` (index) and `web/data/surrogates/*.js` (one per model): produced by `python3 engine/fit_surrogate.py` from `engine/runs/*.jsonl` (including `.shard-K-of-N` files), which come from `engine/batch.py`. `engine/validate.py` adds each model's `holdout` result. `engine/runs/` (training and `runs/test/`) is git-ignored.
- `engine/weather/*.ddy|*.stat`: fetched by `python3 engine/fetch_weather.py` from the DOE EnergyPlus weather library and committed.
- `engine/weather/global/*.json`, `engine/stations_global.json`, `web/data/loads-locations.js`: rerun `python3 engine/fetch_weather_global.py` (lists and downloads the whole DOE library, about 180 MB, into a temporary cache) after changing `engine/lib/locations.py`, `engine/countries.json` or `engine/stations.json`.

## Rules for this codebase

- **No invented numbers.** Every default lives in `engine/archetypes.json` with a `source`. Set `"verify": true` unless it was checked against the cited standard. Values with no source stay out of the defaults, or are added as user inputs. Sampling ranges in `engine/variables.json` are design-space bounds, not defaults.
- **Keep these pairs in sync:**
  - `engine/lib/features.py` ↔ `web/core.js` (`features`, `expand`).
  - `engine/lib/scenario.py` (`resolve`, `GEOMETRY_PLACEHOLDERS`) ↔ `web/core.js` (`defaults`, `PLACEHOLDERS`).
  - `engine/tests/test_surrogate.py` checks both. Changing the feature list invalidates trained surrogates; retrain.
- **IDF objects are written as named fields.** In `engine/lib/idf.py`, each object is a list of `(IDD field name, value)` pairs, and the tests compare the names and their order with the EnergyPlus IDD. Add new objects the same way, using the exact IDD field names.
- **Result labelling.**
  - Results are always tagged by source, EnergyPlus run or surrogate, and the surrogate's out-of-fold error is shown with it.
  - Don't show surrogate output when a fixed input has changed (`fixed_inputs` in `variables.json`).
  - Sizing factors stay explicit and default to 1.0.
- **Peaks are one-hour averages** (`engine/lib/results.py`, window = `TIMESTEPS_PER_HOUR` in `engine/lib/idf.py`). Single-timestep maxima are start-up transients whose size depends on the timestep; they are reported as `max_timestep_w`, never as the peak. Training records also keep clock-hour profiles (`hourly_w_m2`) so a change of peak definition needs a refit, not new runs.
- **Global locations:** instant estimates outside the 27 trained stations come from a stand-in station (`engine/lib/locations.py standin`). Always label them as stand-ins, with the design-condition differences. EnergyPlus runs use the location's own design days. Keep `features.mirror_ns` and `core.js mirrorNS` in sync (tested).
- **Middle-floor scaling** is done in `engine/lib/results.py` with the model's per-zone `scale`, not with EnergyPlus zone multipliers. Keep it that way so the scaling stays auditable.
- **Status:** heating peaks are validated against hand calcs on real EnergyPlus 25.2 runs; cooling peaks are not yet checked against an independent reference (README Status section). Treat results as validation-stage, not production.
- **Training vs test data:** `batch.py` trains with seed 1; `validate.py` tests with seed 9001 and stores runs in `engine/runs/test/`. Never fit on test runs or validate with the training seed.
- **Backward-compatible inputs:** older run records may lack newer scenario fields (for example `oa_ach`); feature code must treat a missing field as its neutral value rather than failing.
- **Outdoor-air outputs** (`Zone Ideal Loads Outdoor Air ...`) are the load before heat recovery; recovery is reported separately (`heat_recovery_w`) and is already netted out of the supply-air totals. Don't add or subtract it from the totals again.
