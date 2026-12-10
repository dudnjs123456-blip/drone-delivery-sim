/**
 * OpenStreetMap(Overpass `out geom` JSON) → 시뮬레이터 지도(src/data/map.json 형식).
 * 의존성 없는 순수 JS. CLI(scripts/import-map.mjs)와 테스트가 같이 쓴다.
 *
 * 좌표: 중심 위경도를 원점으로 한 ENU (x = 동, y = 북, m). bounds = ±halfSizeM.
 * 설정(config.ts kitchen.profiles·fleet.perStore)과 시나리오(scenarios.ts)가 쓰는 ID 는 고정이다:
 *   dock-a, dock-c, store-chicken, store-pizza, store-bunsik, store-cafe, station-n, station-s
 */

export const ATTRIBUTION = '© OpenStreetMap contributors (ODbL)';

export const PRESETS = {
  suseong: { lat: 35.8315, lon: 128.6185, half: 400, name: '대구 수성못 주변 (OSM)' },
  beomeo: { lat: 35.8585, lon: 128.6255, half: 400, name: '대구 범어동 (OSM)' },
  dongseongno: { lat: 35.869, lon: 128.5958, half: 400, name: '대구 동성로 (OSM)' },
};

/** 대구 프리셋: 실제로는 대구공항(K2) 관제권 안이지만 OSM 에는 없다 */
export const DAEGU_PRESETS = new Set(['suseong', 'beomeo', 'dongseongno']);

const FLOOR_M = 3;
const MIN_AREA_M2 = 20;
const SIMPLIFY_M = 1;
const STORE_RADIUS_M = 200;
const DOCK_MAX_ROOF_M = 40;
const STATION_PAD_SPACING_M = 30;
const STATION_CLEAR_M = 8;
const NFZ_TOP_M = 150;

/** 종류별 기본 높이 (m) — height·building:levels 가 없을 때 */
const DEFAULT_HEIGHT = {
  apartments: 45,
  residential: 15,
  house: 8,
  detached: 8,
  semidetached_house: 8,
  terrace: 9,
  commercial: 15,
  retail: 10,
  office: 30,
  hotel: 30,
  industrial: 10,
  warehouse: 8,
  school: 15,
  university: 18,
  hospital: 25,
  church: 15,
  public: 15,
  civic: 15,
  garage: 4,
  garages: 4,
  shed: 3,
  roof: 4,
  kiosk: 3,
  yes: 10,
};

// ── 좌표 ──

export function makeProjector(lat0, lon0) {
  const phi = (lat0 * Math.PI) / 180;
  const mLat = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi);
  const mLon = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi);
  return {
    toEnu: (lat, lon) => [(lon - lon0) * mLon, (lat - lat0) * mLat],
    toLatLon: (x, y) => [lat0 + y / mLat, lon0 + x / mLon],
  };
}

/** Overpass 질의: 중심에서 half + 여유만큼의 사각형 */
export function overpassQuery(lat, lon, half) {
  const { toLatLon } = makeProjector(lat, lon);
  const pad = half + 80;
  const [s, w] = toLatLon(-pad, -pad);
  const [n, e] = toLatLon(pad, pad);
  const bb = `${s.toFixed(6)},${w.toFixed(6)},${n.toFixed(6)},${e.toFixed(6)}`;
  return `[out:json][timeout:120];
(
  way["building"](${bb});
  relation["building"]["type"="multipolygon"](${bb});
  node["amenity"~"^(restaurant|fast_food|cafe)$"](${bb});
  way["amenity"~"^(restaurant|fast_food|cafe)$"](${bb});
  nwr["power"="substation"](${bb});
  nwr["landuse"="military"](${bb});
  nwr["aeroway"="helipad"](${bb});
  way["highway"](${bb});
  nwr["natural"="water"](${bb});
  nwr["leisure"~"^(park|garden|playground|pitch)$"](${bb});
  nwr["landuse"~"^(grass|park|recreation_ground|forest)$"](${bb});
  way["amenity"="parking"](${bb});
  node["natural"="tree"](${bb});
);
out geom;`;
}

// ── 기하 ──

const r1 = (v) => Math.round(v * 10) / 10;

export function polygonArea(poly) {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  return a / 2;
}

export function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segDist(x, y, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}

/** 다각형까지 거리 (안이면 0) */
export function distanceToPolygon(x, y, poly) {
  if (pointInPolygon(x, y, poly)) return 0;
  return edgeDistance(x, y, poly);
}

/** 다각형 변까지 거리 (안이든 밖이든) */
function edgeDistance(x, y, poly) {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) best = Math.min(best, segDist(x, y, poly[j][0], poly[j][1], poly[i][0], poly[i][1]));
  return best;
}

export function centroid(poly) {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const f = poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
    a += f;
    cx += (poly[j][0] + poly[i][0]) * f;
    cy += (poly[j][1] + poly[i][1]) * f;
  }
  if (Math.abs(a) < 1e-9) return [poly[0][0], poly[0][1]];
  return [cx / (3 * a), cy / (3 * a)];
}

/** Douglas-Peucker (열린 선) */
function dp(pts, eps) {
  if (pts.length < 3) return pts;
  const [ax, ay] = pts[0];
  const [bx, by] = pts[pts.length - 1];
  let idx = -1;
  let dmax = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = segDist(pts[i][0], pts[i][1], ax, ay, bx, by);
    if (d > dmax) {
      dmax = d;
      idx = i;
    }
  }
  if (dmax <= eps) return [pts[0], pts[pts.length - 1]];
  return [...dp(pts.slice(0, idx + 1), eps).slice(0, -1), ...dp(pts.slice(idx), eps)];
}

/** 닫힌 다각형 단순화 (마지막 = 첫 점은 넣지 않는다) */
export function simplifyRing(ring, eps = SIMPLIFY_M) {
  let pts = ring.slice();
  if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
  if (pts.length < 4) return pts;
  // 가장 먼 두 점으로 나눠 각각 단순화
  let far = 0;
  let fd = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
    if (d > fd) {
      fd = d;
      far = i;
    }
  }
  const a = dp(pts.slice(0, far + 1), eps);
  const b = dp([...pts.slice(far), pts[0]], eps);
  const out = [...a.slice(0, -1), ...b.slice(0, -1)];
  return out.length >= 3 ? out : pts;
}

/** 다각형의 긴 축: 가장 긴 변 방향 u, 수직 v, 중심, 축 방향 길이 L·폭 W */
function principalFrame(poly) {
  let best = 0;
  let ux = 1;
  let uy = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const dx = poly[i][0] - poly[j][0];
    const dy = poly[i][1] - poly[j][1];
    const l = Math.hypot(dx, dy);
    if (l > best) {
      best = l;
      ux = dx / l;
      uy = dy / l;
    }
  }
  const vx = -uy;
  const vy = ux;
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const [x, y] of poly) {
    const pu = x * ux + y * uy;
    const pv = x * vx + y * vy;
    minU = Math.min(minU, pu);
    maxU = Math.max(maxU, pu);
    minV = Math.min(minV, pv);
    maxV = Math.max(maxV, pv);
  }
  const cu = (minU + maxU) / 2;
  const cv = (minV + maxV) / 2;
  return { u: [ux, uy], v: [vx, vy], c: [cu * ux + cv * vx, cu * uy + cv * vy], L: maxU - minU, W: maxV - minV };
}

const at = (f, a, b) => [f.c[0] + f.u[0] * a + f.v[0] * b, f.c[1] + f.u[1] * a + f.v[1] * b];

/** 모든 점이 옥상 안, 변에서 margin 이상 */
function allInside(points, poly, margin) {
  return points.every(([x, y]) => pointInPolygon(x, y, poly) && edgeDistance(x, y, poly) >= margin);
}

// ── 태그 ──

function num(v) {
  if (v === undefined || v === null) return null;
  const m = String(v).replace(',', '.').match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
}

function heightOf(tags) {
  const h = num(tags.height) ?? num(tags['building:height']);
  if (h !== null && h > 0) return { h, estimated: false };
  const lv = num(tags['building:levels']);
  if (lv !== null && lv > 0) return { h: lv * FLOOR_M, estimated: false };
  return { h: DEFAULT_HEIGHT[tags.building] ?? DEFAULT_HEIGHT.yes, estimated: true };
}

function isUnderground(tags) {
  return tags.building === 'underground' || tags.location === 'underground' || (num(tags.layer) ?? 0) < 0 || tags['building:levels'] === '0';
}

function isFood(tags) {
  return ['restaurant', 'fast_food', 'cafe'].includes(tags.amenity);
}

/** 가게 종류별 음식점 적합도 (높을수록 좋음, 0 = 아무 음식점) */
const STORE_KINDS = {
  'store-chicken': { label: '치킨집', match: (t) => /chicken|치킨|통닭/i.test(`${t.cuisine ?? ''} ${t.name ?? ''}`) },
  'store-pizza': { label: '피자집', match: (t) => /pizza|피자/i.test(`${t.cuisine ?? ''} ${t.name ?? ''}`) },
  'store-bunsik': { label: '분식집', match: (t) => /분식|떡볶이|김밥|bunsik|tteokbokki|gimbap|korean/i.test(`${t.cuisine ?? ''} ${t.name ?? ''}`) },
  'store-cafe': { label: '카페', match: (t) => t.amenity === 'cafe' || /coffee|cafe|카페|커피/i.test(`${t.cuisine ?? ''} ${t.name ?? ''}`) },
};

// ── 변환 ──

/**
 * @param {{elements: any[]}} osm Overpass out geom JSON
 * @param {{lat: number, lon: number, halfSizeM: number, name?: string}} opt
 * @returns {{ map: any, report: any }}
 */
export function osmToMap(osm, opt) {
  const { lat, lon, halfSizeM: half } = opt;
  const { toEnu } = makeProjector(lat, lon);
  const elements = osm.elements ?? [];
  const warnings = [];
  const inBounds = (x, y, m = 0) => Math.abs(x) <= half - m && Math.abs(y) <= half - m;
  const ring = (geom) => geom.map((g) => toEnu(g.lat, g.lon));

  // 건물
  const buildings = [];
  let estimated = 0;
  let skipped = { underground: 0, small: 0, outside: 0, open: 0 };
  const addBuilding = (id, tags, geom) => {
    if (!geom || geom.length < 4) return void skipped.open++;
    const first = geom[0];
    const last = geom[geom.length - 1];
    if (first.lat !== last.lat || first.lon !== last.lon) return void skipped.open++;
    if (isUnderground(tags)) return void skipped.underground++;
    const pts = simplifyRing(ring(geom)).map(([x, y]) => [r1(x), r1(y)]);
    if (pts.length < 3) return void skipped.small++;
    if (Math.abs(polygonArea(pts)) < MIN_AREA_M2) return void skipped.small++;
    if (!pts.every(([x, y]) => inBounds(x, y))) return void skipped.outside++;
    const { h, estimated: est } = heightOf(tags);
    if (est) estimated++;
    const levels = num(tags['building:levels']) ?? h / FLOOR_M;
    const apt = tags.building === 'apartments' || (tags.building === 'residential' && levels >= 5);
    buildings.push({
      id,
      kind: apt ? 'APARTMENT' : 'COMMERCIAL',
      ...(tags.name ? { name: tags.name } : {}),
      footprint: pts,
      heightM: Math.round(Math.max(3, Math.min(200, h)) * 10) / 10,
    });
  };
  for (const e of elements) {
    const tags = e.tags ?? {};
    if (!tags.building || tags.building === 'no') continue;
    if (e.type === 'way') addBuilding(`osm-w${e.id}`, tags, e.geometry);
    else if (e.type === 'relation') {
      let k = 0;
      for (const m of e.members ?? []) {
        if (m.type === 'way' && m.role === 'outer') addBuilding(`osm-r${e.id}-${k++}`, tags, m.geometry);
      }
    }
  }
  if (!buildings.some((b) => b.kind === 'APARTMENT')) throw new Error('범위 안에 아파트(building=apartments 또는 5층 이상 residential)가 없습니다. 중심 좌표나 --half 를 바꿔 보세요');

  // 음식점 (노드, 또는 면이면 중심)
  const food = [];
  for (const e of elements) {
    const tags = e.tags ?? {};
    if (!isFood(tags)) continue;
    let p = null;
    if (e.type === 'node') p = toEnu(e.lat, e.lon);
    else if (e.geometry?.length) p = centroid(ring(e.geometry));
    if (p && inBounds(p[0], p[1], 5)) food.push({ x: p[0], y: p[1], tags, id: `${e.type}/${e.id}` });
  }

  // 비행금지구역
  const noFlyZones = [];
  for (const e of elements) {
    const tags = e.tags ?? {};
    const kind = tags.power === 'substation' ? '변전소' : tags.landuse === 'military' ? '군사 지역' : tags.aeroway === 'helipad' ? '헬기장' : null;
    if (!kind) continue;
    let c;
    let rad;
    if (e.type === 'node') {
      c = toEnu(e.lat, e.lon);
      rad = 30;
    } else {
      const geom = e.geometry ?? (e.members ?? []).flatMap((m) => m.geometry ?? []);
      if (!geom.length) continue;
      const pts = ring(geom);
      c = centroid(pts.length > 2 ? pts : [...pts, pts[0], pts[0]]);
      rad = Math.max(...pts.map(([x, y]) => Math.hypot(x - c[0], y - c[1]))) + 20;
    }
    if (!inBounds(c[0], c[1], -rad)) continue;
    noFlyZones.push({ id: `nfz-${noFlyZones.length + 1}`, name: `${kind}${tags.name ? ` (${tags.name})` : ''}`, center: { x: r1(c[0]), y: r1(c[1]) }, radiusM: Math.round(Math.min(rad, 300)), minZ: 0, maxZ: NFZ_TOP_M });
  }
  const inNfz = (x, y, margin = 10) => noFlyZones.some((z) => Math.hypot(x - z.center.x, y - z.center.y) < z.radiusM + margin);

  // 도크: 옥상에 격납고 3×3(5m) + 패드 (긴 변 ≥ 50m 면 2개)
  const commercial = buildings.filter((b) => b.kind === 'COMMERCIAL' && b.heightM <= DOCK_MAX_ROOF_M);
  const dockLayout = (b) => {
    const f = principalFrame(b.footprint);
    if (f.W < 14 || f.L < 29) return null;
    // 격납고는 12칸(긴 축 4줄 × 3)을 먼저, 안 들어가면 9칸(3 × 3)
    for (const rows of [[-7.5, -2.5, 2.5, 7.5], [-5, 0, 5]]) {
      const half = rows[rows.length - 1];
      let pads;
      let pc;
      if (f.L >= 50) {
        pc = 0;
        pads = [at(f, -(f.L / 2 - 10), 0), at(f, f.L / 2 - 10, 0)];
      } else {
        // 패드 1개: 한쪽 끝, 격납고는 반대쪽으로 비켜 (패드와 9m 이상)
        pc = Math.max(-f.L / 2 + 2 + half, Math.min(0, f.L / 2 - 17 - half));
        pads = [at(f, f.L / 2 - 8, 0)];
      }
      const parking = [];
      for (const a of rows) for (const bb of [-5, 0, 5]) parking.push(at(f, pc + a, bb));
      if (!allInside([...pads, ...parking], b.footprint, 1.5)) continue;
      if (pads.some(([px, py]) => parking.some(([x, y]) => Math.hypot(px - x, py - y) < 9))) continue;
      if ([...pads, ...parking].some(([x, y]) => inNfz(x, y))) continue;
      if (!padsClearOfTaller(pads, b, buildings)) return null;
      const center = at(f, pc, 0);
      return { b, f, pads, parking, center };
    }
    return null;
  };
  const foodNear = (x, y, r) => food.filter((p) => Math.hypot(p.x - x, p.y - y) <= r).length;
  // 아파트에서 너무 멀면 비행이 길어진다: 아파트 무게중심까지 1km 당 2점 감점
  const aptPts = buildings.filter((b) => b.kind === 'APARTMENT').map((b) => centroid(b.footprint));
  const aptC = [aptPts.reduce((s, p) => s + p[0], 0) / aptPts.length, aptPts.reduce((s, p) => s + p[1], 0) / aptPts.length];
  const cands = commercial
    .map(dockLayout)
    .filter(Boolean)
    .filter((d) => inBounds(d.center[0], d.center[1], 30))
    .map((d) => ({ ...d, score: foodNear(d.center[0], d.center[1], 150) + Math.min(d.f.L, 80) / 200 - (2 * Math.hypot(d.center[0] - aptC[0], d.center[1] - aptC[1])) / 1000 }))
    .sort((a, b) => b.score - a.score);
  if (cands.length < 2) throw new Error(`도크를 올릴 상가 옥상이 부족합니다 (후보 ${cands.length}곳, 2곳 필요). --half 를 500~600 으로 늘리거나 중심을 상가가 많은 곳으로 옮겨 보세요`);
  const first = cands[0];
  const far = (min) => cands.find((c) => c !== first && Math.hypot(c.center[0] - first.center[0], c.center[1] - first.center[1]) >= min);
  let second = far(150);
  if (!second) {
    second = far(60);
    if (second) warnings.push('150m 이상 떨어진 도크 후보가 없어 60m 이상으로 골랐습니다');
  }
  if (!second) throw new Error('서로 60m 이상 떨어진 도크 후보가 없습니다');
  // dock-a 는 북쪽(시나리오는 dock-c 를 쓴다)
  const [na, nc] = first.center[1] >= second.center[1] ? [first, second] : [second, first];
  const mkDock = (d, id, name) => ({
    id,
    name,
    kind: 'HUB',
    buildingId: d.b.id,
    position: { x: r1(d.center[0]), y: r1(d.center[1]), z: d.b.heightM },
    pads: d.pads.length,
    padsAt: d.pads.map(([x, y]) => [r1(x), r1(y)]),
    parkingAt: d.parking.map(([x, y]) => [r1(x), r1(y)]),
    parking: d.parking.length,
  });
  const docks = [mkDock(na, 'dock-a', '도크 A'), mkDock(nc, 'dock-c', '도크 C')];
  const usedPads = docks.flatMap((d) => d.padsAt.slice(0, 1).map(([x, y]) => ({ x, y, b: d.buildingId })));
  // 공용 도크 격납고 칸: 같은 옥상의 가게 도크가 겹치지 않게
  const usedSpots = docks.flatMap((d) => d.parkingAt.map(([x, y]) => ({ x, y })));
  // 드론 스루 운영 때 공용 도크는 첫 패드만 쓴다. 두 번째 패드 자리에 가게 패드가 들어올 수 있게 첫 패드만 피한다

  // 가게: 도크 200m 안 실제 음식점
  const buildingAt = (x, y) =>
    buildings.find((b) => pointInPolygon(x, y, b.footprint)) ??
    buildings.filter((b) => edgeDistance(x, y, b.footprint) < 25).sort((a, b) => edgeDistance(x, y, a.footprint) - edgeDistance(x, y, b.footprint))[0];
  const taken = new Set();
  const stores = [];
  const plan = [
    ['store-chicken', docks[0], na],
    ['store-pizza', docks[0], na],
    ['store-bunsik', docks[1], nc],
    ['store-cafe', docks[1], nc],
  ];
  for (const [sid, dock, cand] of plan) {
    const kind = STORE_KINDS[sid];
    const near = food
      .filter((p) => !taken.has(p.id) && Math.hypot(p.x - dock.position.x, p.y - dock.position.y) <= STORE_RADIUS_M)
      .map((p) => ({ p, d: Math.hypot(p.x - dock.position.x, p.y - dock.position.y), m: kind.match(p.tags) }))
      .sort((a, b) => Number(b.m) - Number(a.m) || a.d - b.d);
    let pos;
    let bld;
    let realName = null;
    const pick = near.find((c) => buildingAt(c.p.x, c.p.y));
    if (pick) {
      taken.add(pick.p.id);
      bld = buildingAt(pick.p.x, pick.p.y);
      // 가게 위치는 건물 벽 바로 앞 (주방 → 덤웨이터·직원이 이 벽에서 출발)
      pos = nearestOnRing(pick.p.x, pick.p.y, bld.footprint);
      realName = pick.p.tags.name ?? null;
    } else {
      // 근처 음식점이 없으면 도크 건물 1층
      bld = cand.b;
      const k = stores.filter((s) => s.buildingId === bld.id).length;
      pos = nearestOnRing(cand.center[0] + cand.f.v[0] * 100 * (k ? -1 : 1), cand.center[1] + cand.f.v[1] * 100 * (k ? -1 : 1), bld.footprint);
      warnings.push(`${kind.label}: 도크 ${STORE_RADIUS_M}m 안에 음식점이 없어 도크 건물 1층에 둡니다`);
    }
    const dist = Math.hypot(pos[0] - dock.position.x, pos[1] - dock.position.y);
    stores.push({
      id: sid,
      name: realName ? `${kind.label}(${realName})` : kind.label,
      buildingId: bld.id,
      position: { x: r1(pos[0]), y: r1(pos[1]), z: 0 },
      dockId: dock.id,
      walkToDockSec: Math.round(60 + dist),
    });
  }

  // 드론 스루: 가게 건물 옥상에 패드 1개 + 적재 칸이 들어가면 가게 전용 도크
  for (const st of stores) {
    const b = buildings.find((x) => x.id === st.buildingId);
    const t = b && b.heightM <= DOCK_MAX_ROOF_M ? thruLayout(b, usedPads, usedSpots, inNfz, buildings) : null;
    if (!t) {
      warnings.push(`${st.name}: 건물 옥상에 드론 스루 패드가 들어가지 않아 ${st.dockId === 'dock-a' ? '도크 A' : '도크 C'}를 함께 씁니다`);
      continue;
    }
    const id = `thru-${st.id.replace('store-', '')}`;
    usedPads.push({ x: t.pad[0], y: t.pad[1], b: b.id });
    usedSpots.push(...[...t.parking, t.shelf].map(([x, y]) => ({ x, y })));
    docks.push({
      id,
      name: `${STORE_KINDS[st.id].label} 드론 스루`,
      kind: 'THRU',
      storeId: st.id,
      buildingId: b.id,
      position: { x: r1(t.pad[0]), y: r1(t.pad[1]), z: b.heightM },
      pads: 1,
      padsAt: [[r1(t.pad[0]), r1(t.pad[1])]],
      parkingAt: t.parking.map(([x, y]) => [r1(x), r1(y)]),
      parking: t.parking.length,
      shelfAt: [r1(t.shelf[0]), r1(t.shelf[1])],
    });
    st.thruDockId = id;
  }

  // 같은 옥상에 가게 드론 스루 패드가 있는 공용 도크만, 드론 스루 운영 때 앞쪽 패드 하나로 줄인다
  for (const d of docks) {
    if (d.kind === 'HUB' && d.pads > 1 && docks.some((t) => t.kind === 'THRU' && t.buildingId === d.buildingId)) d.padsWithThru = 1;
  }

  // 이름 없는 아파트는 번호를 붙인다 (주문·라벨에 id 가 보이지 않게)
  let unnamed = 0;
  for (const b of buildings) if (b.kind === 'APARTMENT' && !b.name) b.name = `아파트 ${++unnamed}`;

  // 스테이션: 아파트를 남북 2-means 로 나누고 각 묶음 중심에서 빈 땅을 나선형으로 찾는다
  const apts = buildings.filter((b) => b.kind === 'APARTMENT');
  const ac = apts.map((b) => ({ b, c: centroid(b.footprint) }));
  let ys = ac.map((a) => a.c[1]).sort((a, b) => a - b);
  let mN = ys[Math.floor(ys.length * 0.75)];
  let mS = ys[Math.floor(ys.length * 0.25)];
  let groups = [[], []];
  for (let it = 0; it < 20; it++) {
    groups = [[], []];
    for (const a of ac) groups[Math.abs(a.c[1] - mN) <= Math.abs(a.c[1] - mS) ? 0 : 1].push(a);
    if (!groups[0].length || !groups[1].length) break;
    const nN = groups[0].reduce((s, a) => s + a.c[1], 0) / groups[0].length;
    const nS = groups[1].reduce((s, a) => s + a.c[1], 0) / groups[1].length;
    if (nN === mN && nS === mS) break;
    mN = nN;
    mS = nS;
  }
  if (!groups[1].length) groups = [groups[0].slice(0, Math.ceil(groups[0].length / 2)), groups[0].slice(Math.ceil(groups[0].length / 2))];
  const stationPads = (x, y) => [-1, 0, 1].map((k) => [x + k * STATION_PAD_SPACING_M, y]);
  const free = (x, y, others) =>
    stationPads(x, y).every(
      ([px, py]) =>
        inBounds(px, py, 15) &&
        !inNfz(px, py) &&
        // 높은 건물 옆일수록 더 띄운다 (강풍 속 수직 이착륙에 빌딩풍이 세다): 8m 와 10m + 높이 10% 중 큰 값
        buildings.every((b) => distanceToPolygon(px, py, b.footprint) >= Math.max(STATION_CLEAR_M, 10 + b.heightM * 0.1)) &&
        others.every((o) => Math.hypot(px - o[0], py - o[1]) >= STATION_PAD_SPACING_M),
    );
  const placed = [];
  const stations = [];
  for (const [gi, g] of groups.entries()) {
    const gx = g.reduce((s, a) => s + a.c[0], 0) / g.length;
    const gy = g.reduce((s, a) => s + a.c[1], 0) / g.length;
    let found = null;
    for (let r = 0; r <= 350 && !found; r += 5) {
      const n = Math.max(1, Math.round((2 * Math.PI * r) / 5));
      for (let k = 0; k < n; k++) {
        const ang = (2 * Math.PI * k) / n;
        const x = gx + r * Math.cos(ang);
        const y = gy + r * Math.sin(ang);
        if (free(x, y, placed)) {
          found = [x, y];
          break;
        }
      }
    }
    if (!found) throw new Error(`${gi === 0 ? '북쪽' : '남쪽'} 아파트 묶음 근처에 스테이션 패드 3개(30m 간격)를 둘 빈 땅이 없습니다`);
    placed.push(...stationPads(found[0], found[1]));
    stations.push({ x: r1(found[0]), y: r1(found[1]) });
  }
  // 북쪽이 station-n
  stations.sort((a, b) => b.y - a.y);
  const serves = [[], []];
  for (const a of ac) {
    const d0 = Math.hypot(a.c[0] - stations[0].x, a.c[1] - stations[0].y);
    const d1 = Math.hypot(a.c[0] - stations[1].x, a.c[1] - stations[1].y);
    serves[d0 <= d1 ? 0 : 1].push(a.b.id);
  }
  const stationList = [
    { id: 'station-n', name: '북측 스테이션', position: { ...stations[0], z: 0 }, pads: 3, couriers: 2, servesBuildingIds: serves[0] },
    { id: 'station-s', name: '남측 스테이션', position: { ...stations[1], z: 0 }, pads: 3, couriers: 2, servesBuildingIds: serves[1] },
  ];

  // 화면 장식: 도로·물·공원·주차장·나무 (시뮬레이션에는 쓰지 않는다)
  const decor = osmDecor(elements, ring, inBounds);

  const map = {
    version: 1,
    name: opt.name ?? `OSM ${lat.toFixed(4)}, ${lon.toFixed(4)}`,
    attribution: ATTRIBUTION,
    origin: { lat, lon },
    bounds: { minX: -half, minY: -half, maxX: half, maxY: half },
    buildings,
    stores,
    docks,
    stations: stationList,
    noFlyZones,
    roads: decor.roads,
    areas: decor.areas,
    trees: decor.trees,
    // 불러올 때 빈 블록에 도심·산업 건물을 자동 배치 (OSM 에 건물이 적은 지역 보완, 비행 판정에 포함)
    ...(opt.fill === false ? {} : { fillCity: { seed: 20261130, maxBuildings: 400 } }),
  };
  const report = {
    buildings: buildings.length,
    apartments: apts.length,
    commercial: buildings.length - apts.length,
    heightEstimated: estimated,
    skipped,
    food: food.length,
    dockCandidates: cands.length,
    docks: docks.map((d) => ({ id: d.id, buildingId: d.buildingId, name: buildings.find((b) => b.id === d.buildingId)?.name ?? null, x: d.position.x, y: d.position.y, z: d.position.z, pads: d.pads })),
    stores: stores.map((s) => ({ id: s.id, name: s.name, walkToDockSec: s.walkToDockSec, thru: s.thruDockId ?? null })),
    stations: stationList.map((s) => ({ id: s.id, x: s.position.x, y: s.position.y, serves: s.servesBuildingIds.length })),
    noFlyZones: noFlyZones.length,
    roads: decor.roads.length,
    areas: decor.areas.length,
    trees: decor.trees.length,
    warnings,
  };
  return { map, report };
}

const ROAD = {
  motorway: ['major', 20], trunk: ['major', 18], primary: ['major', 16], secondary: ['major', 13], tertiary: ['major', 11],
  motorway_link: ['major', 9], trunk_link: ['major', 9], primary_link: ['major', 9], secondary_link: ['major', 8], tertiary_link: ['major', 8],
  residential: ['minor', 7], unclassified: ['minor', 7], living_street: ['minor', 6], road: ['minor', 7],
  service: ['service', 5],
  footway: ['path', 2.5], pedestrian: ['path', 4], path: ['path', 2], cycleway: ['path', 2.5], steps: ['path', 2],
};

/** 열린 선 조각들을 끝점끼리 이어 닫힌 고리로 (multipolygon outer 가 여러 way 로 나뉜 경우) */
function joinRings(parts) {
  const key = (p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;
  const rest = parts.map((p) => p.slice());
  const rings = [];
  while (rest.length) {
    let cur = rest.shift();
    let grew = true;
    while (key(cur[0]) !== key(cur[cur.length - 1]) && grew) {
      grew = false;
      for (let i = 0; i < rest.length; i++) {
        const q = rest[i];
        const end = key(cur[cur.length - 1]);
        if (key(q[0]) === end) cur = cur.concat(q.slice(1));
        else if (key(q[q.length - 1]) === end) cur = cur.concat(q.slice(0, -1).reverse());
        else continue;
        rest.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (cur.length >= 4 && key(cur[0]) === key(cur[cur.length - 1])) rings.push(cur);
  }
  return rings;
}

function osmDecor(elements, ring, inBounds) {
  const roads = [];
  const areas = [];
  const trees = [];
  const pt = (p) => [r1(p[0]), r1(p[1])];
  const polysOf = (e) => {
    if (e.type === 'way' && e.geometry?.length >= 4) return [ring(e.geometry)];
    if (e.type === 'relation') return joinRings((e.members ?? []).filter((m) => m.role === 'outer' && m.geometry?.length).map((m) => ring(m.geometry)));
    return [];
  };
  for (const e of elements) {
    const t = e.tags ?? {};
    if (t.building) continue;
    if (e.type === 'way' && t.highway && ROAD[t.highway] && e.geometry?.length >= 2) {
      const pts = ring(e.geometry);
      if (!pts.some(([x, y]) => inBounds(x, y, -60))) continue;
      const simple = pts.length > 2 ? simplifyOpen(pts, 1) : pts;
      const [kind, w] = ROAD[t.highway];
      const lanes = num(t.lanes);
      roads.push({ kind, widthM: lanes && kind !== 'path' ? Math.max(w * 0.6, lanes * 3.3) : w, points: simple.map(pt) });
      continue;
    }
    if (e.type === 'node' && t.natural === 'tree') {
      const [x, y] = ring([e])[0];
      if (inBounds(x, y)) trees.push(pt([x, y]));
      continue;
    }
    const kind =
      t.natural === 'water' ? 'water' : t.amenity === 'parking' ? 'parking' : t.leisure || ['grass', 'park', 'recreation_ground', 'forest'].includes(t.landuse) ? 'park' : null;
    if (!kind) continue;
    for (const poly of polysOf(e)) {
      if (!poly.some(([x, y]) => inBounds(x, y, -100))) continue;
      const simple = simplifyRing(poly, 1.5);
      if (simple.length >= 3 && Math.abs(polygonArea(simple)) > 30) areas.push({ kind, polygon: simple.map(pt) });
    }
  }
  // 큰 것부터 (작은 면이 위에 그려지도록 순서는 화면이 정한다)
  areas.sort((a, b) => Math.abs(polygonArea(b.polygon)) - Math.abs(polygonArea(a.polygon)));
  return { roads: roads.slice(0, 3000), areas: areas.slice(0, 1500), trees: trees.slice(0, 4000) };
}

function simplifyOpen(pts, eps) {
  return dp(pts, eps);
}

function nearestOnRing(x, y, poly) {
  let best = [poly[0][0], poly[0][1]];
  let bd = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[j];
    const [bx, by] = poly[i];
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    const px = ax + t * dx;
    const py = ay + t * dy;
    const d = Math.hypot(x - px, y - py);
    if (d < bd) {
      bd = d;
      best = [px, py];
    }
  }
  return best;
}

/** 옥상 패드가 더 높은 이웃 건물 벽에서 10m + (높이 차의 10%) 이상 떨어져 있는지 */
function padsClearOfTaller(pads, b, buildings) {
  return buildings.every((o) => {
    if (o.id === b.id || o.heightM <= b.heightM) return true;
    const need = 10 + (o.heightM - b.heightM) * 0.1;
    return pads.every(([x, y]) => distanceToPolygon(x, y, o.footprint) >= need);
  });
}

/** 가게 옥상: 패드 1개(한쪽 끝) + 적재 칸 2×3(5m) + 선반. 다른 패드와 30m 이상 */
function thruLayout(b, usedPads, usedSpots, inNfz, buildings) {
  const f = principalFrame(b.footprint);
  if (f.L < 24 || f.W < 11) return null;
  for (const sgn of [1, -1]) {
    const pad = at(f, sgn * (f.L / 2 - 7), 0);
    if (usedPads.some((p) => Math.hypot(p.x - pad[0], p.y - pad[1]) < 30)) continue;
    const pc = sgn * (f.L / 2 - 7 - 12.5);
    const parking = [];
    for (const a of [-2.5, 2.5]) for (const bb of [-5, 0, 5]) parking.push(at(f, pc + a, bb));
    const shelf = at(f, sgn * (f.L / 2 - 7 - 7), f.W / 2 > 8 ? 4 : 0);
    if (!allInside([pad, ...parking, shelf], b.footprint, 1.5)) continue;
    const near = (pts, r) => pts.some(([x, y]) => usedSpots.some((q) => Math.hypot(q.x - x, q.y - y) < r));
    if (near([pad], 9) || near([...parking, shelf], 4)) continue;
    if (!padsClearOfTaller([pad], b, buildings)) continue;
    if ([pad, ...parking].some(([x, y]) => inNfz(x, y))) continue;
    return { pad, parking, shelf };
  }
  return null;
}
