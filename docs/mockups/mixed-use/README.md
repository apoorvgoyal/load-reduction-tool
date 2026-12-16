# Mixed-use page design (mockup)

Agreed layout for single-use and mixed-use buildings on one page. Live mockup:
https://claude.ai/artifact/CAuK52DA5Bo1ysobEfT8fE (these files are its source, kept
here as the reference for the build; they render only in that design canvas).

1. **First load (`Load.dc.html`).** No start page. A project setup bar across the
   top asks for four entries every time the tool opens: location, floor area,
   floors and building type (the nine types, or "Mixed use"). The workspace below
   stays dimmed until all four are set. Opening a project file skips the setup.
2. **One use (`Single.dc.html`).** Setup bar filled; below it the tool as today.
   An "Advanced settings" switch at the bottom of the left panel.
3. **Mixed use (`Mixed.dc.html`, interactive).** Choosing Mixed use opens a
   collapsible "Program split" panel under the setup bar: one slider per use, as
   a share of floor area, kept at 100%. Results show each use's share of the
   peaks and the peak breakdown (walls, roof, windows, sun, people, lighting,
   equipment, fresh air, air leaks) for the whole building or one use.
   "Advanced settings" adds the design condition, sizing factors, supply air,
   zone geometry and system allowances to the left panel, and a design-day table
   (building and each use alone) to the results.

## How the mixed-use numbers are made

- **By share of area (default):** each use is run once in EnergyPlus as the whole
  building; a split is those runs weighted by share and added hour by hour on
  each design day, then the highest one-hour average is taken. Moving a slider
  needs no new run. In dry climates, uses that peak on different design days
  make the result fall below the weighted sum of peaks (up to about 4% in tests
  for Phoenix and Denver), so peaks must not simply be weighted.
- **Placed on floors (option):** `engine/lib/mixed.py` stacks uses floor by
  floor (ground, middle, top) from per-use runs; a one-use stack reproduces the
  ordinary run exactly.
- The breakdown of each use comes from its own run, weighted by its share.

Numbers in the mockup are from real EnergyPlus 25.2 runs (Chicago O'Hare,
172,223 ft², 8 floors, typical inputs): office alone 263.9 tons / 2,420 MBH;
12.5% retail, 50% office, 37.5% hotel 295.1 tons / 2,777 MBH. The mockup's
sliders weight design-day peaks; the tool will add hourly results.
