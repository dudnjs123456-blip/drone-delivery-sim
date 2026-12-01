/**
 * 화면 장식 배치 (도로·보도·화단·주차장·광장·물·공원·나무·가로등·차). 시뮬레이션에는 쓰지 않는다.
 * 도로는 지도에 있으면(실제 지도) 그것을, 없으면(가상 단지) 건물 배치에서 만든 것(src/sim/map/roads.ts)을 쓴다.
 * 도심 느낌: 바닥은 콘크리트, 잔디는 공원과 아파트 화단에만, 가로수는 큰길에만, 아파트 앞 주차 줄과 달리는 차.
 */
import { stationPads } from '@/sim/map/pads';
import { mapRoads } from '@/sim/map/roads';
import { distanceToPolygon } from '@/sim/pathfinding/obstacles';
import type { MapArea, MapData, MapRoad, Vec2Tuple } from '@/sim/types';

export interface Decor {
  roads: MapRoad[];
  areas: MapArea[];
  /** 건물 둘레 보도 (바깥으로 넓힌 다각형) */
  sidewalks: Vec2Tuple[][];
  /** 아파트 둘레 화단 (보도 밖 잔디) */
  lawns: Vec2Tuple[][];
  /** 주차장 바닥 */
  parking: Vec2Tuple[][];
  trees: { x: number; y: number; s: number; tone: number }[];
  lamps: { x: number; y: number; yaw: number }[];
  /** 세워 둔 차 */
  cars: { x: number; y: number; yaw: number; color: number }[];
  /** 도로를 달리는 차: 도로 번호, 시작 거리, 속도(m/s, 음수면 반대 방향), 차로 옆 거리, 색 */
  traffic: { road: number; s0: number; v: number; lane: number; color: number }[];
}

let seed = 11;
const rnd = () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};

/** 볼록에 가까운 다각형을 바깥으로 d 만큼 넓힌다 (꼭짓점 마이터, 과하게 뾰족하면 자른다) */
export function offsetPolygon(poly: readonly Vec2Tuple[], d: number): Vec2Tuple[] {
  const n = poly.length;
  const out: Vec2Tuple[] = [];
  for (let i = 0; i < n; i++) {
    const p = poly[(i + n - 1) % n];
    const c = poly[i];
    const q = poly[(i + 1) % n];
    const n1 = norm(c[1] - p[1], -(c[0] - p[0]));
    const n2 = norm(q[1] - c[1], -(q[0] - c[0]));
    let mx = n1[0] + n2[0];
    let my = n1[1] + n2[1];
    const ml = Math.hypot(mx, my) || 1;
    mx /= ml;
    my /= ml;
    const cos = Math.max(0.5, mx * n1[0] + my * n1[1]);
    out.push([c[0] + (mx * d) / cos, c[1] + (my * d) / cos]);
  }
  return out;
}
const norm = (x: number, y: number): [number, number] => {
  const l = Math.hypot(x, y) || 1;
  return [x / l, y / l];
};

function segDist(px: number, py: number, a: Vec2Tuple, b: Vec2Tuple) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0;
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}

/** 차 색: 흰·검정·회색·은색이 대부분 */
const CAR_COLORS = ['#f4f4f2', '#f4f4f2', '#1d1f22', '#1d1f22', '#8d9196', '#c3c6ca', '#c3c6ca', '#3b4f7a', '#7a2a2a', '#d9d4c5'];
export const carColor = (k: number) => CAR_COLORS[k % CAR_COLORS.length];

export function buildDecor(map: MapData, density: number): Decor {
  seed = 11;
  const roads = mapRoads(map);
  const areas: MapArea[] = [...(map.areas ?? [])];
  // 스테이션 광장 (패드 줄 + 둘레 14m)
  for (const st of map.stations) {
    const pads = stationPads(st);
    const xs = pads.map((p) => p.x);
    const [a, b] = [Math.min(...xs) - 14, Math.max(...xs) + 14];
    areas.push({ kind: 'plaza', polygon: [[a, st.position.y - 14], [b, st.position.y - 14], [b, st.position.y + 14], [a, st.position.y + 14]] });
  }
  const sidewalks = map.buildings.map((b) => offsetPolygon(b.footprint, b.kind === 'APARTMENT' ? 4 : 3));
  const apts = map.buildings.filter((b) => b.kind === 'APARTMENT');
  const lawns = apts.map((b) => offsetPolygon(b.footprint, 15));

  // 거리 계산을 빠르게: 건물·도로 구간 경계 상자
  const bbox = map.buildings.map((b) => {
    const xs = b.footprint.map((p) => p[0]);
    const ys = b.footprint.map((p) => p[1]);
    return { b, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  });
  const segs = roads.flatMap((r) => r.points.slice(1).map((p, i) => ({ a: r.points[i], b: p, w: r.widthM })));
  const nearBuilding = (x: number, y: number, r: number) =>
    bbox.some((e) => x > e.x0 - r && x < e.x1 + r && y > e.y0 - r && y < e.y1 + r && distanceToPolygon(x, y, e.b.footprint) < r);
  const onRoad = (x: number, y: number, extra: number) =>
    segs.some((g) => {
      const m = g.w / 2 + extra;
      if (x < Math.min(g.a[0], g.b[0]) - m || x > Math.max(g.a[0], g.b[0]) + m || y < Math.min(g.a[1], g.b[1]) - m || y > Math.max(g.a[1], g.b[1]) + m) return false;
      return segDist(x, y, g.a, g.b) < m;
    });
  const onArea = (x: number, y: number, kinds: MapArea['kind'][]) => areas.some((a) => kinds.includes(a.kind) && distanceToPolygon(x, y, a.polygon) < 2);
  const inBounds = (x: number, y: number) => x > map.bounds.minX && x < map.bounds.maxX && y > map.bounds.minY && y < map.bounds.maxY;
  const pads = map.stations.flatMap((s) => stationPads(s));
  const nearPad = (x: number, y: number, r: number) => pads.some((p) => Math.hypot(p.x - x, p.y - y) < r);

  // 주차장: 아파트 긴 벽을 따라 한 줄 (벽에서 6~11.5m), 그리고 OSM 주차장
  const parking: Vec2Tuple[][] = areas.filter((a) => a.kind === 'parking').map((a) => a.polygon);
  const cars: Decor['cars'] = [];
  for (const b of apts) {
    const f = b.footprint;
    for (let i = 0; i < f.length; i++) {
      const [ax, ay] = f[i];
      const [bx, by] = f[(i + 1) % f.length];
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 24) continue;
      const ux = (bx - ax) / len;
      const uy = (by - ay) / len;
      const nx = uy;
      const ny = -ux;
      const strip: Vec2Tuple[] = [
        [ax + nx * 6, ay + ny * 6],
        [bx + nx * 6, by + ny * 6],
        [bx + nx * 11.5, by + ny * 11.5],
        [ax + nx * 11.5, ay + ny * 11.5],
      ];
      const blocked =
        strip.some(([x, y]) => onRoad(x, y, 0.5) || nearPad(x, y, 18) || !inBounds(x, y)) ||
        map.buildings.some((o) => o !== b && strip.some(([x, y]) => distanceToPolygon(x, y, o.footprint) < 2));
      if (blocked) continue;
      parking.push(strip);
      // 칸마다 차 (70% 찬다), 벽과 수직으로
      for (let t = 2; t + 2 < len; t += 2.7) {
        if (rnd() > 0.7) continue;
        cars.push({ x: ax + ux * t + nx * 8.7, y: ay + uy * t + ny * 8.7, yaw: Math.atan2(ny, nx), color: Math.floor(rnd() * 100) });
      }
    }
  }
  // OSM 주차장 안: 격자로
  for (const a of areas.filter((x) => x.kind === 'parking')) {
    const poly = a.polygon;
    const xs = poly.map((p) => p[0]);
    const ys = poly.map((p) => p[1]);
    for (let x = Math.min(...xs) + 2; x < Math.max(...xs) - 2; x += 2.7)
      for (let y = Math.min(...ys) + 3; y < Math.max(...ys) - 3; y += 6.5) {
        if (rnd() > 0.6 || distanceToPolygon(x, y, poly) > 0 || nearBuilding(x, y, 1.5)) continue;
        cars.push({ x, y, yaw: Math.PI / 2, color: Math.floor(rnd() * 100) });
      }
  }

  const trees: Decor['trees'] = [];
  const lamps: Decor['lamps'] = [];
  const maxTrees = Math.round(900 * density);
  const okTree = (x: number, y: number) =>
    inBounds(x, y) && !nearBuilding(x, y, 4) && !onArea(x, y, ['water', 'plaza', 'parking']) && !onRoad(x, y, 1) && !nearPad(x, y, 16) && !parking.some((p) => distanceToPolygon(x, y, p) < 1);
  for (const [x, y] of map.trees ?? []) if (trees.length < maxTrees && okTree(x, y)) trees.push({ x, y, s: 0.8 + rnd() * 0.4, tone: rnd() });
  // 가로수는 큰길에만 (양옆, 18m 간격), 가로등은 큰길·단지 도로
  for (const rd of roads) {
    if (rd.kind === 'path' || rd.kind === 'service') continue;
    const off = rd.widthM / 2 + 2.5;
    for (let i = 1; i < rd.points.length; i++) {
      const [ax, ay] = rd.points[i - 1];
      const [bx, by] = rd.points[i];
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 1) continue;
      const ux = (bx - ax) / len;
      const uy = (by - ay) / len;
      if (rd.kind === 'major')
        for (let t = 9; t < len; t += 18)
          for (const side of [1, -1]) {
            const x = ax + ux * t - uy * off * side;
            const y = ay + uy * t + ux * off * side;
            if (trees.length < maxTrees && okTree(x, y)) trees.push({ x, y, s: 0.8 + rnd() * 0.25, tone: 0.4 + rnd() * 0.3 });
          }
      for (let t = 15; t < len; t += 32) {
        const x = ax + ux * t - uy * (rd.widthM / 2 + 1);
        const y = ay + uy * t + ux * (rd.widthM / 2 + 1);
        if (inBounds(x, y) && !nearBuilding(x, y, 2) && !nearPad(x, y, 16)) lamps.push({ x, y, yaw: Math.atan2(uy, ux) });
      }
    }
  }
  // 아파트 화단의 조경수 (화단 테두리를 따라 띄엄띄엄), 공원 안
  for (const lawn of lawns)
    for (let k = 0; k < lawn.length; k++) {
      const [ax, ay] = lawn[k];
      const [bx, by] = lawn[(k + 1) % lawn.length];
      const len = Math.hypot(bx - ax, by - ay);
      for (let t = 6; t < len; t += 14) {
        const x = ax + ((bx - ax) * t) / len;
        const y = ay + ((by - ay) * t) / len;
        if (trees.length < maxTrees && okTree(x, y)) trees.push({ x, y, s: 0.7 + rnd() * 0.3, tone: rnd() });
      }
    }
  for (const a of areas.filter((x) => x.kind === 'park')) {
    const xs = a.polygon.map((p) => p[0]);
    const ys = a.polygon.map((p) => p[1]);
    const area = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
    for (let k = 0; k < Math.min(60, area / 300) && trees.length < maxTrees; k++) {
      const x = Math.min(...xs) + rnd() * (Math.max(...xs) - Math.min(...xs));
      const y = Math.min(...ys) + rnd() * (Math.max(...ys) - Math.min(...ys));
      if (distanceToPolygon(x, y, a.polygon) === 0 && okTree(x, y)) trees.push({ x, y, s: 0.8 + rnd() * 0.5, tone: rnd() });
    }
  }
  // 달리는 차: 큰길·단지 도로에, 길이에 비례해서
  const traffic: Decor['traffic'] = [];
  const maxCars = Math.round(120 * density);
  roads.forEach((rd, ri) => {
    if (rd.kind === 'path') return;
    let len = 0;
    for (let i = 1; i < rd.points.length; i++) len += Math.hypot(rd.points[i][0] - rd.points[i - 1][0], rd.points[i][1] - rd.points[i - 1][1]);
    const n = Math.floor(len / (rd.kind === 'major' ? 90 : 220));
    for (let k = 0; k < n && traffic.length < maxCars; k++) {
      const dir = rnd() < 0.5 ? 1 : -1;
      traffic.push({ road: ri, s0: rnd() * len, v: dir * (rd.kind === 'major' ? 9 + rnd() * 5 : 5 + rnd() * 3), lane: dir * Math.max(1.6, rd.widthM / 4), color: Math.floor(rnd() * 100) });
    }
  });
  return { roads, areas, sidewalks, lawns, parking, trees, lamps, cars, traffic };
}
