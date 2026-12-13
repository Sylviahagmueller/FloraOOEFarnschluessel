function createGbifCellLayer(filters, checklistKey, bounds, period, order) {
  const namespace = "http://www.w3.org/2000/svg";
  const tileSize = 256;
  const params = new URLSearchParams({
    ...filters, year: period.year, checklistKey, srs: "EPSG:3857", bin: "hex",
    hexPerTile: window.matchMedia("(pointer: coarse)").matches ? "12" : "18"
  });
  const controllers = new WeakMap();

  const layer = L.gridLayer({
    tileSize,
    noWrap: true,
    bounds,
    zIndex: 300 + order,
    attribution: '<a href="https://www.gbif.org/">GBIF-Fundnachweise</a>',
    className: "gbif-occurrences " + period.id
  });

  layer.createTile = function ({ x, y, z }, done) {
    const tile = document.createElementNS(namespace, "svg");
    tile.setAttribute("viewBox", `0 0 ${tileSize} ${tileSize}`);
    tile.style.overflow = "hidden";
    const controller = new AbortController();
    controllers.set(tile, controller);

    async function render() {
      const response = await fetch(
        `https://api.gbif.org/v2/map/occurrence/adhoc/${z}/${x}/${y}.mvt?${params}`,
        { signal: controller.signal }
      );
      if (response.status === 204) return;
      // GBIF meldet bei manchen leeren Randkacheln einen fehlenden Layer.
      if (response.status === 400 &&
          (await response.text()).trim() === "Tile is missing the expected layer: occurrence") {
        const corner = (dx, dy) => L.CRS.EPSG3857.pointToLatLng(
          L.point((x + dx) * tileSize, (y + dy) * tileSize), z
        );
        const nw = corner(0, 0);
        const se = corner(1, 1);
        const search = new URLSearchParams({
          ...filters, year: period.year, checklistKey, limit: "0",
          decimalLongitude: [nw.lng, se.lng].join(","),
          decimalLatitude: [se.lat, nw.lat].join(",")
        });
        const check = await fetch("https://api.gbif.org/v1/occurrence/search?" + search,
          { signal: controller.signal });
        if (check.ok && (await check.json()).count === 0) return;
      }
      if (!response.ok) throw new Error(`GBIF-Kachel: HTTP ${response.status}`);
      const [bytes, [{ VectorTile }, { default: Pbf }]] = await Promise.all([
        response.arrayBuffer(), gbifVectorDecoder()
      ]);
      if (controller.signal.aborted) return;
      const occurrence = new VectorTile(new Pbf(bytes)).layers.occurrence;
      if (!occurrence) return;

      for (let index = 0; index < occurrence.length; index += 1) {
        const feature = occurrence.feature(index);
        const [left, top, right, bottom] = feature.bbox();
        if (feature.type !== 3 || right <= 0 || bottom <= 0 ||
            left >= feature.extent || top >= feature.extent) continue;

        const { geometry } = feature.toGeoJSON(x, y, z);
        if (geometry.type !== "Polygon") continue;
        const polygon = toGbifPolygon(geometry.coordinates[0]);
        const query = new URLSearchParams({ view: "table", ...filters, year: period.year, geometry: polygon });
        const link = document.createElementNS(namespace, "a");
        link.setAttribute("href", "https://www.gbif.org/occurrence/search?" + query);
        link.setAttribute("target", "_blank");
        link.setAttribute("rel", "noopener");
        link.setAttribute("tabindex", "-1");
        const total = feature.properties.total;
        const description = total === 1 ? text("1 Nachweis", "1 record") : total.toLocaleString(document.documentElement.lang) + text(" Nachweise", " records");
        link.dataset.description = description + " · " + period.label;
        link.setAttribute("aria-label", link.dataset.description + text(" auf GBIF ansehen", " on GBIF"));
        link.classList.add("gbif-cell-link");

        const scale = tileSize / feature.extent;
        const shape = document.createElementNS(namespace, "circle");
        shape.setAttribute("cx", (left + right) * scale / 2);
        shape.setAttribute("cy", (top + bottom) * scale / 2);
        const radiusRatio = filters.gadmGid ? .44 : .31;
        const radius = (bottom - top) * scale * radiusRatio;
        const hitArea = shape.cloneNode();
        hitArea.setAttribute("r", radius);
        hitArea.setAttribute("fill", "transparent");
        hitArea.setAttribute("stroke", "transparent");
        hitArea.setAttribute("stroke-width", "2");
        hitArea.setAttribute("vector-effect", "non-scaling-stroke");
        hitArea.style.pointerEvents = "all";
        hitArea.style.cursor = "pointer";
        shape.setAttribute("r", radius * .85);
        shape.classList.add("gbif-cell");
        shape.dataset.count = total;
        shape.dataset.intensity = total <= 2 ? "low" : total <= 10 ? "medium" : "high";
        link.append(hitArea, shape);
        tile.append(link);
      }
    }

    render().then(() => {
      if (!controller.signal.aborted) done(null, tile);
    }).catch(error => {
      if (!controller.signal.aborted) done(error, tile);
    });
    return tile;
  };
  layer.on("tileunload", ({ tile }) => controllers.get(tile)?.abort());
  return layer;
}

let gbifDecoderPromise;
function gbifVectorDecoder() {
  gbifDecoderPromise ??= Promise.all([
    import("https://cdn.jsdelivr.net/npm/@mapbox/vector-tile@2.0.4/+esm"),
    import("https://cdn.jsdelivr.net/npm/pbf@4.0.1/+esm")
  ]).catch(error => {
    gbifDecoderPromise = undefined;
    throw error;
  });
  return gbifDecoderPromise;
}

function toGbifPolygon(points) {
  // GBIF erwartet den Außenring gegen den Uhrzeigersinn und in Längengrad-Breitengrad-Reihenfolge.
  const area = points.slice(1).reduce((sum, [x, y], index) => {
    const [previousX, previousY] = points[index];
    return sum + previousX * y - x * previousY;
  }, 0);
  const ring = area < 0 ? [...points].reverse() : points;
  return "POLYGON((" + ring.map(([x, y]) => `${x.toFixed(7)} ${y.toFixed(7)}`).join(",") + "))";
}
