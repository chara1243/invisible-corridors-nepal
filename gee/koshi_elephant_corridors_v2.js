// ============================================================================
// THE INVISIBLE CORRIDORS v2: elephant movement in Nepal's eastern Terai
// Google Earth Engine (JavaScript)
// NOTE: if these assets are already in your Imports panel, delete this block.
// ============================================================================
var Koshiprovince = ee.FeatureCollection('projects/arctic-plasma-486709-s4/assets/Koshiprovince'),
    mechinagar = ee.FeatureCollection('projects/arctic-plasma-486709-s4/assets/mechinagar'),
    nepal = ee.FeatureCollection('projects/arctic-plasma-486709-s4/assets/Nepal1'),
    chure = ee.FeatureCollection('projects/arctic-plasma-486709-s4/assets/ChureNepal'),
    MAHANANDA_WLS = ee.Geometry.Point([88.2833, 26.55]),   // VERIFY (see notes)
    mechiwatershed = ee.FeatureCollection('projects/arctic-plasma-486709-s4/assets/mechi_watershed'),
    mechiriver = ee.FeatureCollection('projects/arctic-plasma-486709-s4/assets/mechirivers');

// ---------------------------------------------------------------- SETTINGS
var YEARS = [1990, 2000, 2010, 2020, 2025];
var SCALE = 300;                 // corridor modelling resolution (m)
var CRS = 'EPSG:32645';          // UTM 45N
var SLACK = 1.05;                // corridor = within 5% of least cost
var CONFLICT_ASSET = null;       // your conflict points (asset path), if any
var FOLDER = 'Elephant_Corridors_Koshi';

// Includes the India side, so paths can leave and re-enter Nepal
var REGION = ee.Geometry.Rectangle([86.8, 26.3, 88.45, 27.0], null, false);

var NODES = {
  Mahananda: MAHANANDA_WLS,
  Bahundangi: ee.Geometry.Point([88.1551, 26.7891]),   // DHM station, ward 1
  Jhalthal: ee.Geometry.Point([87.7500, 26.5833]),     // verify
  Letang: ee.Geometry.Point([87.4500, 26.7333]),       // verify
  SundarHaraicha: ee.Geometry.Point([87.3500, 26.6500]),
  KoshiTappu: ee.Geometry.Point([87.0500, 26.6500])
};

var LINKS = [
  ['Mahananda', 'Bahundangi'], ['Bahundangi', 'Jhalthal'],
  ['Bahundangi', 'Letang'], ['Jhalthal', 'SundarHaraicha'],
  ['Letang', 'KoshiTappu'], ['SundarHaraicha', 'KoshiTappu'],
  ['Mahananda', 'KoshiTappu']
];

var CLASS_NAMES = ['Forest', 'Grass_shrub', 'Cropland', 'Built', 'Water', 'Bare', 'Wetland'];
var CLASS_COLORS = ['006400', 'b5d96a', 'ffd966', 'fa0000', '0064c8', 'b4b4b4', '00cf75'];

// ============================================================ 1. LANDSAT
var BANDS = ['blue', 'green', 'red', 'nir', 'swir1', 'swir2'];

function prepare(isOLI) {
  return function(img) {
    var clear = img.select('QA_PIXEL').bitwiseAnd(63).eq(0);
    var src = isOLI ? ['SR_B2', 'SR_B3', 'SR_B4', 'SR_B5', 'SR_B6', 'SR_B7']
                    : ['SR_B1', 'SR_B2', 'SR_B3', 'SR_B4', 'SR_B5', 'SR_B7'];
    var sr = img.select(src, BANDS).multiply(0.0000275).add(-0.2);
    if (!isOLI) {  // TM/ETM+ to OLI harmonisation (Roy et al. 2016)
      sr = sr.multiply([0.8474, 0.8483, 0.9047, 0.8462, 0.8937, 0.9071])
             .add([0.0003, 0.0088, 0.0061, 0.0412, 0.0254, 0.0172]);
    }
    return sr.updateMask(clear).toFloat();
  };
}

var dem = ee.Image('USGS/SRTMGL1_003').select('elevation');
var slope = ee.Terrain.slope(dem).rename('slope');

// Three-year, dry-season (Nov-Apr) median composite
function composite(year) {
  function get(id, isOLI) {
    return ee.ImageCollection('LANDSAT/' + id + '/C02/T1_L2')
      .filterBounds(REGION)
      .filterDate((year - 1) + '-01-01', (year + 1) + '-12-31')
      .filter(ee.Filter.calendarRange(11, 4, 'month'))
      .filter(ee.Filter.lt('CLOUD_COVER', 60))
      .map(prepare(isOLI));
  }
  var col = year < 2013
    ? get('LT05', false).merge(get('LE07', false))
    : get('LC08', true).merge(get('LC09', true));
  var c = col.median();
  return c.addBands([
    c.normalizedDifference(['nir', 'red']).rename('NDVI'),
    c.normalizedDifference(['swir1', 'nir']).rename('NDBI'),
    c.normalizedDifference(['green', 'swir1']).rename('MNDWI'),
    dem, slope
  ]).clip(REGION);
}

// ================================================= 2. LAND COVER (one method)
// One Random Forest, trained on 2021 ESA WorldCover, applied to every epoch
var worldcover = ee.ImageCollection('ESA/WorldCover/v200').first()
  .remap([10, 20, 30, 40, 50, 60, 80, 90], [1, 2, 2, 3, 4, 6, 5, 7])
  .rename('class');

var training = composite(2021);
var samples = training.addBands(worldcover).stratifiedSample({
  numPoints: 300, classBand: 'class', region: REGION,
  scale: 30, seed: 42, tileScale: 8, geometries: true
}).randomColumn('r', 42);

var rf = ee.Classifier.smileRandomForest(100).train(
  samples.filter(ee.Filter.lt('r', 0.7)), 'class', training.bandNames());

// Agreement with WorldCover, NOT field accuracy
var confusion = samples.filter(ee.Filter.gte('r', 0.7))
  .classify(rf).errorMatrix('class', 'classification');

// ============================================================ 3. DRIVERS
var roads = ee.FeatureCollection('projects/sat-io/open-datasets/GRIP4/South-East-Asia')
  .filterBounds(REGION);                       // static, c. 2018
var roadDist = roads.distance(3000).unmask(3000).rename('road_dist');
var water = ee.Image('JRC/GSW1_4/GlobalSurfaceWater').select('occurrence').unmask(0);

function builtFraction(year) {
  return ee.Image('JRC/GHSL/P2023A/GHS_BUILT_S/' + year)
    .select('built_surface').divide(10000).unmask(0);
}

// Weighted resistance, 1-100. Weights are ASSUMPTIONS: calibrate them.
function resistance(lc, year) {
  var rLc = lc.remap([1, 2, 3, 4, 5, 6, 7], [1, 5, 40, 100, 30, 25, 5], 40);
  var rSlope = slope.divide(30).multiply(100).clamp(1, 100);
  var rBuilt = builtFraction(year).multiply(300).clamp(1, 100);
  var rRoad = roadDist.divide(-500).exp().multiply(100);
  var rWater = water.divide(100).multiply(60);
  return rLc.multiply(0.50)
    .add(rBuilt.multiply(0.20))
    .add(rRoad.multiply(0.15))
    .add(rSlope.multiply(0.10))
    .add(rWater.multiply(0.05))
    .max(1).rename('resistance')
    .reproject({crs: CRS, scale: SCALE})
    .clip(REGION);
}

// ========================================================== 4. CORRIDORS
function costFrom(res, point) {
  var src = ee.Image(0).byte()
    .paint(ee.FeatureCollection([ee.Feature(point.buffer(1500))]), 1);
  return res.cumulativeCost({source: src, maxDistance: 200000});
}

function analyse(year) {
  var lc = composite(year).classify(rf).rename('class');
  var res = resistance(lc, year);
  var cost = {};
  Object.keys(NODES).forEach(function(n) { cost[n] = costFrom(res, NODES[n]); });

  var bands = [], costs = {};
  LINKS.forEach(function(l) {
    var name = l[0] + '_' + l[1];
    var total = cost[l[0]].add(cost[l[1]]).rename('c');
    var min = ee.Number(total.reduceRegion({
      reducer: ee.Reducer.min(), geometry: REGION,
      crs: CRS, scale: SCALE, maxPixels: 1e9
    }).get('c'));
    bands.push(total.lte(min.multiply(SLACK)).unmask(0).rename(name));
    costs[name] = min;
  });
  var links = ee.Image.cat(bands);
  return {
    lc: lc, res: res, links: links, costs: costs,
    // number of links using each pixel (shared segments = priority areas)
    network: links.reduce(ee.Reducer.sum()).rename('network').clip(REGION)
  };
}

var results = {};
YEARS.forEach(function(y) { results[y] = analyse(y); });

var first = results[YEARS[0]];
var last = results[YEARS[YEARS.length - 1]];
var wasUsed = first.network.gt(0), isUsed = last.network.gt(0);
var change = ee.Image(0)
  .where(wasUsed.and(isUsed), 1)          // persistent
  .where(wasUsed.and(isUsed.not()), 2)    // ghost
  .where(wasUsed.not().and(isUsed), 3)    // emerging
  .selfMask().rename('change');

// ================================================= 5. RELATIONS AND CONTEXT
var hansen = ee.Image('UMD/hansen/global_forest_change_2024_v1_12');
var forestLoss = hansen.select('loss').selfMask();

var pop = ee.ImageCollection('WorldPop/GP/100m/pop')
  .filter(ee.Filter.eq('year', 2020)).filterBounds(REGION)
  .mosaic().unmask(0).rename('population');

var lights = ee.ImageCollection('NOAA/VIIRS/DNB/MONTHLY_V1/VCMSLCFG')
  .filterDate('2025-01-01', '2026-01-01').select('avg_rad').mean()
  .rename('nightlights');

var rain = ee.ImageCollection('UCSB-CHG/CHIRPS/DAILY')
  .filterDate('2016-01-01', '2026-01-01').sum().divide(10).rename('rain_mm');

var forestDist = last.lc.eq(1).reproject({crs: CRS, scale: 100})
  .fastDistanceTransform(256).sqrt().multiply(100).rename('forest_dist');

// Screening index, 0-1: cropland x people x nearness to forest
var exposure = last.lc.eq(3)
  .multiply(pop.add(1).log().divide(5).clamp(0, 1))
  .multiply(forestDist.divide(-2000).exp())
  .rename('conflict_exposure').clip(REGION);

var chureMask = ee.Image(0).byte().paint(chure, 1);
var protectedAreas = ee.FeatureCollection('WCMC/WDPA/current/polygons')
  .filter(ee.Filter.inList('ISO3', ['NPL', 'IND']));
var paMask = ee.Image(0).byte().paint(protectedAreas, 1);
var riverDist = mechiriver.distance(5000).unmask(5000);

var newBuilt = builtFraction(2025).subtract(builtFraction(1990)).rename('built_change');
var ndviChange = composite(2025).select('NDVI')
  .subtract(composite(1990).select('NDVI')).rename('NDVI_change');

// ============================================================ 6. STATISTICS
function km2(masks, geom, props) {
  var stats = ee.Image.cat(masks).multiply(ee.Image.pixelArea()).divide(1e6)
    .reduceRegion({reducer: ee.Reducer.sum(), geometry: geom,
                   scale: SCALE, maxPixels: 1e10, tileScale: 4});
  return ee.Feature(null, stats).set(props);
}

var zones = {
  Corridor_region: REGION,
  Mechinagar: mechinagar.geometry(),
  Mechi_watershed: mechiwatershed.geometry()
};

var areaRows = [];
Object.keys(zones).forEach(function(z) {
  YEARS.forEach(function(y) {
    var masks = CLASS_NAMES.map(function(n, i) {
      return results[y].lc.eq(i + 1).rename(n);
    });
    areaRows.push(km2(masks, zones[z], {zone: z, year: y}));
  });
});
var areaTable = ee.FeatureCollection(areaRows);

var corridorTable = ee.FeatureCollection(YEARS.map(function(y) {
  var c = results[y].network.gt(0);
  var row = km2([
    c.rename('corridor_km2'),
    c.and(chureMask).rename('in_Chure'),
    c.and(paMask).rename('in_protected'),
    c.and(results[y].lc.eq(3)).rename('through_cropland'),
    c.and(results[y].lc.eq(1)).rename('through_forest'),
    c.and(roadDist.lt(SCALE)).rename('at_roads'),
    c.and(riverDist.lt(500)).rename('near_Mechi_river'),
    c.clip(nepal).rename('inside_Nepal')
  ], REGION, {year: y});
  return row.set(ee.Dictionary(results[y].costs));   // least cost per link
}));

// Koshi compared with all Nepal (WorldCover 2021, coarse 500 m summary)
var nationalTable = ee.FeatureCollection([
  ['Nepal', nepal], ['Koshi', Koshiprovince], ['Chure', chure]
].map(function(z) {
  var masks = CLASS_NAMES.map(function(n, i) { return worldcover.eq(i + 1).rename(n); });
  var stats = ee.Image.cat(masks).multiply(ee.Image.pixelArea()).divide(1e6)
    .reduceRegion({reducer: ee.Reducer.sum(), geometry: z[1].geometry(),
                   scale: 500, maxPixels: 1e10, tileScale: 8});
  return ee.Feature(null, stats).set('zone', z[0]);
}));

// Driver table for correlation / regression in R or Python
var driverSample = ee.Image.cat([
  isUsed.rename('corridor'), last.res, exposure, forestDist, roadDist,
  pop, lights, rain, dem, slope, newBuilt, ndviChange
]).sample({region: REGION, scale: SCALE, numPixels: 3000, seed: 1, tileScale: 8});

// ================================================================ 7. MAPPING
Map.centerObject(REGION, 9);
Map.setOptions('TERRAIN');

function outline(fc, color, width) {
  return fc.style({color: color, width: width, fillColor: '00000000'});
}

var resVis = {min: 1, max: 60, palette: ['1a9850', 'fee08b', 'd73027']};
var lcVis = {min: 1, max: 7, palette: CLASS_COLORS};
YEARS.forEach(function(y) {
  Map.addLayer(results[y].lc, lcVis, 'Land cover ' + y, false);
  Map.addLayer(results[y].res, resVis, 'Resistance ' + y, false);
  Map.addLayer(results[y].network.selfMask(),
    {min: 1, max: 4, palette: ['a6f0a6', '00a000', '004d00']}, 'Corridors ' + y, false);
});

Map.addLayer(forestLoss.clip(REGION), {palette: ['ff00ff']}, 'Forest loss since 2001', false);
Map.addLayer(ndviChange, {min: -0.3, max: 0.3, palette: ['brown', 'white', 'green']}, 'NDVI change', false);
Map.addLayer(newBuilt.updateMask(newBuilt.gt(0.05)), {min: 0, max: 0.5, palette: ['orange', 'red']}, 'New built-up', false);
Map.addLayer(exposure.updateMask(exposure.gt(0.1)), {min: 0.1, max: 0.6, palette: ['yellow', 'orange', 'red']}, 'Conflict exposure', false);
Map.addLayer(change, {min: 1, max: 3, palette: ['0000ff', 'ff0000', '00ff00']}, 'Corridor change', true);
Map.addLayer(outline(nepal, '000000', 2), {}, 'Nepal');
Map.addLayer(outline(Koshiprovince, 'ffffff', 2), {}, 'Koshi Province');
Map.addLayer(outline(chure, '8b4513', 1), {}, 'Chure');
Map.addLayer(outline(protectedAreas, '7b00ff', 1), {}, 'Protected areas');
Map.addLayer(outline(mechiwatershed, '00ffff', 2), {}, 'Mechi watershed');
Map.addLayer(outline(mechinagar, 'ff8c00', 2), {}, 'Mechinagar');
Map.addLayer(mechiriver.style({color: '1e90ff', width: 2}), {}, 'Mechi river');
Object.keys(NODES).forEach(function(n) {
  Map.addLayer(NODES[n], {color: 'red'}, n);
});

var legend = ui.Panel({style: {position: 'bottom-left', padding: '8px'}});
legend.add(ui.Label('Corridor change ' + YEARS[0] + '-' + YEARS[YEARS.length - 1],
  {fontWeight: 'bold'}));
[['0000ff', 'Persistent'], ['ff0000', 'Ghost (lost)'], ['00ff00', 'Emerging']]
  .concat(CLASS_NAMES.map(function(n, i) { return [CLASS_COLORS[i], n]; }))
  .forEach(function(e) {
    legend.add(ui.Panel([
      ui.Label('', {backgroundColor: '#' + e[0], padding: '7px', margin: '2px 6px 2px 0'}),
      ui.Label(e[1], {margin: '2px 0'})
    ], ui.Panel.Layout.flow('horizontal')));
  });
Map.add(legend);

// ====================================================== 8. CHECKS AND CHARTS
print('Agreement with WorldCover:', confusion.accuracy(), confusion);
print('Bahundangi inside Mechinagar?',
  mechinagar.geometry().contains(NODES.Bahundangi, 100));
print(ui.Chart.feature.byFeature(
    areaTable.filter(ee.Filter.eq('zone', 'Mechinagar')), 'year', CLASS_NAMES)
  .setChartType('ColumnChart')
  .setOptions({title: 'Mechinagar land cover (km²)', isStacked: true,
               colors: CLASS_COLORS, hAxis: {format: '####'}}));

if (CONFLICT_ASSET) {
  var checked = ee.Image.cat([isUsed.rename('in_corridor'), exposure])
    .reduceRegions({collection: ee.FeatureCollection(CONFLICT_ASSET),
                    reducer: ee.Reducer.first(), scale: SCALE});
  print('Share of conflict points in corridors:', checked.aggregate_mean('in_corridor'));
  print('Mean exposure at conflict points:', checked.aggregate_mean('conflict_exposure'));
}

// =============================================== 9. EXPORTS (run in Tasks tab)
[['area_by_class', areaTable], ['corridor_stats', corridorTable],
 ['national_context', nationalTable], ['driver_sample', driverSample]
].forEach(function(t) {
  Export.table.toDrive({collection: t[1], description: t[0],
                        folder: FOLDER, fileFormat: 'CSV'});
});

function exportImage(img, name, scale) {
  Export.image.toDrive({image: img, description: name, folder: FOLDER,
    region: REGION, scale: scale, crs: CRS, maxPixels: 1e10});
}
exportImage(change.toByte(), 'corridor_change', SCALE);
exportImage(exposure.toFloat(), 'conflict_exposure', 100);
YEARS.forEach(function(y) {
  exportImage(results[y].lc.toByte(), 'landcover_' + y, 30);
  exportImage(results[y].links.toByte(), 'corridor_links_' + y, SCALE);
});
