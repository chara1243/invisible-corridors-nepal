# Invisible Corridors

**Modelling changes in elephant movement pathways in Nepal's Eastern Terai, 1990–2025**

Author: **Charan Bhattarai**

Website: https://chara1243.github.io/invisible-corridors-nepal/

## Overview
This Google Earth Engine project models potential Asian elephant movement
pathways between Mahananda (India) and Koshi Tappu (Nepal).

## Research questions
1. Which modelled corridors persisted, disappeared or emerged since 1990?
2. How do they relate to cropland, settlements, roads, forest and the Chure?
3. Where might human-elephant conflict exposure be high?

## Method
1. Dry-season Landsat composites (1990, 2000, 2010, 2020, 2025)
2. Random Forest land cover, trained on ESA WorldCover 2021
3. Weighted resistance surface
4. Cumulative-cost corridor modelling
5. Change detection and zonal statistics

## Data
Landsat (USGS), SRTM, ESA WorldCover, GHSL, GRIP4, JRC Global Surface Water,
Hansen Global Forest Change, WorldPop, VIIRS, CHIRPS and WDPA.
Each dataset keeps its own licence and terms.

## How to run
1. Open the [Earth Engine Code Editor](https://code.earthengine.google.com/).
2. Paste in `gee/koshi_elephant_corridors_v2.js`.
3. Replace the asset paths with assets you can access.
4. Click **Run**, then start exports from the **Tasks** tab.

## Limitations
- Results are preliminary and not validated with elephant GPS or sighting data.
- Resistance weights are assumptions.
- Some waypoint coordinates still need verification.
- Land cover accuracy is agreement with WorldCover, not field accuracy.
- Roads are a single snapshot and do not show change over time.

## License
Code: MIT. Third-party data is not covered by this licence.
