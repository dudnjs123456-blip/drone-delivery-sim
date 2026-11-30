/**
 * 화면 장식 배치 (도로·보도·광장·물·공원·나무·가로등). 시뮬레이션에는 쓰지 않는다.
 * 지도에 roads/areas/trees 가 있으면(실제 지도) 그것을 쓰고, 없으면(가상 단지) 건물 배치에서 만든다:
 * 건물이 없는 띠(가로·세로)에 도로를 내고, 도로 양옆에 가로수·가로등, 빈 땅에 나무 무리.
 */
import { stationPads } from '@/sim/map/pads';
import { distanceToPolygon } from '@/sim/pathfinding/obstacles';
import type { MapArea, MapData, MapRoad, Vec2Tuple } from '@/sim/types';

export interface Decor {
  roads: MapRoad[];
  areas: MapArea[];
  /** 건물 둘레 보도 (바깥으로 넓힌 다각형) */
  sidewalks: Vec2Tuple[][];
  trees: { x: number; y: number; s: number; tone: number }[];
  lamps: { x: number; y: number; yaw: number }[];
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

/** 구간 목록을 합친다 */
function merge(iv: [number, number][]): [number, number][] {
  const s = [...iv].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && x[0] <= last[1]) last[1] = Math.max(last[1], x[1]);
    else out.push([x[0], x[1]]);
  }
  return out;
}

function segDist(px: number, py: number, a: Vec2Tuple, b: Vec2Tuple) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0;
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}

/** 건물 없는 띠에 격자 도로를 낸다 (가상 단지용) */
function synthRoads(map: MapData): MapRoad[] {
  const bs = map.buildings;
  if (!bs.length) return [];
  const xs = bs.flatMap((b) => b.footprint.map((p) => p[0]));
  const ys = bs.flatMap((b) => b.footprint.map((p) => p[1]));
  const x0 = Math.max(map.bounds.minX + 10, Math.min(...xs) - 45);
  const x1 = Math.min(map.bounds.maxX - 10, Math.max(...xs) + 45);
  const y0 = Math.max(map.bounds.minY + 10, Math.min(...ys) - 45);
  const y1 = Math.min(map.bounds.maxY - 10, Math.max(...ys) + 45);
  const roads: MapRoad[] = [];
  const band = (axis: 0 | 1) => {
    const iv = merge(bs.map((b) => {
      const v = b.footprint.map((p) => p[axis]);
      return [Math.min(...v) - 6, Math.max(...v) + 6] as [number, number];
    }));
    const mids: number[] = [];
    for (let i = 0; i + 1 < iv.length; i++) if (iv[i + 1][0] - iv[i][1] >= 16) mids.push((iv[i][1] + iv[i + 1][0]) / 2);
    return mids;
  };
  // 단지를 두르는 큰길 + 동 사이 단지 도로
  roads.push({ kind: 'major', widthM: 14, points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]] });
  for (const y of band(1)) roads.push({ kind: 'minor', widthM: 8, points: [[x0, y], [x1, y]] });
  for (const x of band(0)) roads.push({ kind: 'minor', widthM: 8, points: [[x, y0], [x, y1]] });
  return roads;
}

export function buildDecor(map: MapData, density: number): Decor {
  seed = 11;
  const roads = map.roads?.length ? map.roads : synthRoads(map);
  const areas: MapArea[] = [...(map.areas ?? [])];
  // 스테이션 광장 (패드 줄 + 둘레 12m)
  for (const st of map.stations) {
    const pads = stationPads(st);
    const xs = pads.map((p) => p.x);
    const [a, b] = [Math.min(...xs) - 14, Math.max(...xs) + 14];
    areas.push({ kind: 'plaza', polygon: [[a, st.position.y - 14], [b, st.position.y - 14], [b, st.position.y + 14], [a, st.position.y + 14]] });
  }
  const sidewalks = map.buildings.map((b) => offsetPolygon(b.footprint, b.kind === 'APARTMENT' ? 4 : 3));

  const nearBuilding = (x: number, y: number, r: number) => map.buildings.some((b) => distanceToPolygon(x, y, b.footprint) < r);
  const onRoad = (x: number, y: number, extra: number) =>
    roads.some((rd) => rd.points.some((p, i) => i > 0 && segDist(x, y, rd.points[i - 1], p) < rd.widthM / 2 + extra));
  const onArea = (x: number, y: number, kinds: MapArea['kind'][]) =>
    areas.some((a) => kinds.includes(a.kind) && distanceToPolygon(x, y, a.polygon) < 2);
  const inBounds = (x: number, y: number) => x > map.bounds.minX && x < map.bounds.maxX && y > map.bounds.minY && y < map.bounds.maxY;

  const trees: Decor['trees'] = [];
  const lamps: Decor['lamps'] = [];
  const maxTrees = Math.round(2200 * density);
  // 실제 지도의 나무
  for (const [x, y] of map.trees ?? []) if (trees.length < maxTrees) trees.push({ x, y, s: 0.8 + rnd() * 0.5, tone: rnd() });
  // 가로수·가로등: 도로 양옆
  for (const rd of roads) {
    if (rd.kind === 'path') continue;
    const off = rd.widthM / 2 + 3;
    for (let i = 1; i < rd.points.length; i++) {
      const [ax, ay] = rd.points[i - 1];
      const [bx, by] = rd.points[i];
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 1) continue;
      const ux = (bx - ax) / len;
      const uy = (by - ay) / len;
      const step = rd.kind === 'major' ? 11 : 14;
      for (let t = step / 2; t < len; t += step) {
        for (const side of [1, -1]) {
          const x = ax + ux * t - uy * off * side + (rnd() - 0.5) * 1.5;
          const y = ay + uy * t + ux * off * side + (rnd() - 0.5) * 1.5;
          if (!inBounds(x, y) || nearBuilding(x, y, 4) || onArea(x, y, ['water', 'plaza']) || onRoad(x, y, 1)) continue;
          if (trees.length < maxTrees && rnd() < 0.9) trees.push({ x, y, s: 0.85 + rnd() * 0.4, tone: rnd() });
        }
        if (Math.round(t / step) % 3 === 0) {
          const x = ax + ux * t - uy * (rd.widthM / 2 + 1);
          const y = ay + uy * t + ux * (rd.widthM / 2 + 1);
          if (inBounds(x, y) && !nearBuilding(x, y, 2)) lamps.push({ x, y, yaw: Math.atan2(uy, ux) });
        }
      }
    }
  }
  // 빈 땅의 나무 무리 (공원·화단)
  const { minX, minY, maxX, maxY } = map.bounds;
  for (let k = 0; k < 140 * density && trees.length < maxTrees; k++) {
    const cx = minX + rnd() * (maxX - minX);
    const cy = minY + rnd() * (maxY - minY);
    if (nearBuilding(cx, cy, 10) || onRoad(cx, cy, 4) || onArea(cx, cy, ['water', 'plaza'])) continue;
    const n = 3 + Math.floor(rnd() * 8);
    for (let j = 0; j < n && trees.length < maxTrees; j++) {
      const x = cx + (rnd() - 0.5) * 30;
      const y = cy + (rnd() - 0.5) * 30;
      if (inBounds(x, y) && !nearBuilding(x, y, 6) && !onRoad(x, y, 2) && !onArea(x, y, ['water', 'plaza'])) trees.push({ x, y, s: 0.7 + rnd() * 0.7, tone: rnd() });
    }
  }
  // 이착륙 패드 주변은 비운다 (스테이션)
  const pads = map.stations.flatMap((s) => stationPads(s));
  const clear = (t: { x: number; y: number }) => pads.every((p) => Math.hypot(p.x - t.x, p.y - t.y) > 16);
  return { roads, areas, sidewalks, trees: trees.filter(clear), lamps: lamps.filter(clear) };
}
