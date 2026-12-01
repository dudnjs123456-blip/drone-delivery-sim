/**
 * 도심·산업 건물 자동 배치: 빈 블록에 건물을 세워 지도에 더한다 (비행 판정·경로 탐색에 포함).
 *
 * - 도로 위에는 세우지 않고, 가까운 도로 방향에 맞춰 돌린다.
 * - 아파트에서 먼 곳(150m 넘게)은 산업단지: 넓은 창고·공장 8~25m
 * - 그 밖은 상가·오피스: 저층이 많고, 일부는 순항 고도(60m)보다 높은 45~90m (드론이 사이로 돌아가거나 넘어간다)
 * - 운영에 필요한 곳은 비운다: 스테이션 패드(높이에 비례한 거리), 도크·가게 건물(옥상 이착륙), 아파트 벽 32m 안(발코니 진입점),
 *   배송원·직원이 걷는 길, 비행금지구역, 지도 가장자리
 * 같은 지도·같은 seed 면 늘 같은 결과다.
 */
import type { Building, MapData, Vec2Tuple } from '../types';
import { distanceToPolygon } from '../pathfinding/obstacles';
import { pointInPolygon } from '../util/geometry';
import { Rng } from '../util/rng';
import { stationPads } from './pads';
import { mapRoads } from './roads';

const GRID_M = 30;
/** 아파트 벽에서 이만큼은 비운다: 발코니 진입점(20m) + 경로 여유(10m) + 2m */
const APT_CLEAR_M = 32;
const DOCK_BUILDING_CLEAR_M = 25;
const WALK_CLEAR_M = 8;
const ROAD_EDGE_CLEAR_M = 3;
const GAP_M = 6;
const INDUSTRIAL_FROM_APT_M = 150;
/** 도크 → 스테이션 직선에서 이 거리 안은 도심(고층이 많다) */
const DOWNTOWN_M = 140;

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function fillCity(map: MapData, opts: { seed?: number; maxBuildings?: number } = {}): MapData {
  const rng = new Rng(opts.seed ?? 20261130);
  const max = opts.maxBuildings ?? 400;
  const { minX, minY, maxX, maxY } = map.bounds;
  const roads = mapRoads(map);
  // 도로 구간마다 경계 상자 (멀리 있는 구간은 거리 계산을 건너뛴다)
  const segs = roads.flatMap((r) =>
    r.points.slice(1).map((b, i) => {
      const a = r.points[i];
      const m = r.widthM / 2 + ROAD_EDGE_CLEAR_M;
      return { ax: a[0], ay: a[1], bx: b[0], by: b[1], m, x0: Math.min(a[0], b[0]) - m, x1: Math.max(a[0], b[0]) + m, y0: Math.min(a[1], b[1]) - m, y1: Math.max(a[1], b[1]) + m };
    }),
  );
  const apts = map.buildings.filter((b) => b.kind === 'APARTMENT');
  const dockBuildings = new Set([...map.docks.map((d) => d.buildingId), ...map.stores.map((s) => s.buildingId)]);
  const pads = map.stations.flatMap((s) => stationPads(s));
  // 걷는 길: 스테이션 → 맡은 동, 가게 → 도크 건물
  const walks: [number, number, number, number][] = [];
  for (const st of map.stations)
    for (const id of st.servesBuildingIds) {
      const b = map.buildings.find((x) => x.id === id);
      if (!b) continue;
      const c = b.footprint.reduce((s, p) => [s[0] + p[0] / b.footprint.length, s[1] + p[1] / b.footprint.length], [0, 0]);
      walks.push([st.position.x, st.position.y, c[0], c[1]]);
    }
  for (const s of map.stores) {
    const d = map.docks.find((x) => x.id === s.dockId);
    if (d) walks.push([s.position.x, s.position.y, d.position.x, d.position.y]);
  }

  const placed: Building[] = [];
  // 건물 경계 상자 (가장 큰 비움 거리만큼 넓혀서, 밖이면 거리 계산을 건너뛴다)
  const box = (b: Building, m: number) => {
    const xs = b.footprint.map((p) => p[0]);
    const ys = b.footprint.map((p) => p[1]);
    return { b, x0: Math.min(...xs) - m, x1: Math.max(...xs) + m, y0: Math.min(...ys) - m, y1: Math.max(...ys) + m };
  };
  const existing = map.buildings.map((b) => box(b, APT_CLEAR_M + DOCK_BUILDING_CLEAR_M + 15));
  const placedBoxes: ReturnType<typeof box>[] = [];
  const ok = (poly: Vec2Tuple[], h: number): boolean => {
    const pts: Vec2Tuple[] = [...poly];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      pts.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    }
    const c = pts.reduce((s, p) => [s[0] + p[0] / pts.length, s[1] + p[1] / pts.length], [0, 0]) as Vec2Tuple;
    pts.push(c);
    for (const [x, y] of pts) {
      if (x < minX + 15 || x > maxX - 15 || y < minY + 15 || y > maxY - 15) return false;
      for (const g of segs) if (x >= g.x0 && x <= g.x1 && y >= g.y0 && y <= g.y1 && segDist(x, y, g.ax, g.ay, g.bx, g.by) < g.m) return false;
      for (const e of existing) {
        if (x < e.x0 || x > e.x1 || y < e.y0 || y > e.y1) continue;
        const b = e.b;
        const d = distanceToPolygon(x, y, b.footprint);
        if (d < GAP_M) return false;
        if (b.kind === 'APARTMENT' && d < APT_CLEAR_M) return false;
        if (dockBuildings.has(b.id) && d < DOCK_BUILDING_CLEAR_M + Math.max(0, h - b.heightM) * 0.1) return false;
      }
      for (const e of placedBoxes) if (x >= e.x0 && x <= e.x1 && y >= e.y0 && y <= e.y1 && distanceToPolygon(x, y, e.b.footprint) < GAP_M) return false;
      // 스테이션 패드: 수직 이착륙 기둥에 빌딩풍이 덜 닿게 10m + 높이 10% + 5m
      for (const p of pads) if (Math.hypot(x - p.x, y - p.y) < 15 + h * 0.1) return false;
      for (const [ax, ay, bx, by] of walks) if (segDist(x, y, ax, ay, bx, by) < WALK_CLEAR_M) return false;
      for (const z of map.noFlyZones) if (Math.hypot(x - z.center.x, y - z.center.y) < z.radiusM + 5) return false;
      for (const a of map.areas ?? []) if ((a.kind === 'water' || a.kind === 'park') && pointInPolygon(x, y, a.polygon)) return false;
    }
    // 반대로 다른 건물이 이 안에 있지 않게
    const px = poly.map((p) => p[0]);
    const py = poly.map((p) => p[1]);
    const [qx0, qx1, qy0, qy1] = [Math.min(...px), Math.max(...px), Math.min(...py), Math.max(...py)];
    for (const e of [...existing, ...placedBoxes]) {
      if (e.x1 < qx0 || e.x0 > qx1 || e.y1 < qy0 || e.y0 > qy1) continue;
      for (const [x, y] of e.b.footprint) if (pointInPolygon(x, y, poly)) return false;
    }
    return true;
  };

  const nearestRoadDir = (x: number, y: number): number => {
    let best = Infinity;
    let ang = 0;
    for (const g of segs) {
      const d = segDist(x, y, g.ax, g.ay, g.bx, g.by);
      if (d < best) {
        best = d;
        ang = Math.atan2(g.by - g.ay, g.bx - g.ax);
      }
    }
    return ang;
  };
  const aptDist = (x: number, y: number) => apts.reduce((m, b) => Math.min(m, distanceToPolygon(x, y, b.footprint)), Infinity);
  // 배송 길목: 도크 → 스테이션 직선. 이 근처를 도심(고층)으로 해서 드론이 건물 사이를 지나게 한다
  const corridors = map.docks.flatMap((d) => map.stations.map((st) => [d.position.x, d.position.y, st.position.x, st.position.y] as const));
  const corridorDist = (x: number, y: number) => corridors.reduce((m, [ax, ay, bx, by]) => Math.min(m, segDist(x, y, ax, ay, bx, by)), Infinity);

  /** 직사각형 건물 하나를 (cx, cy) 에 세워 본다. 크기를 줄여 가며 들어가면 넣는다 */
  let seq = 0;
  const tryPlace = (cx: number, cy: number, w: number, d: number, h: number, kind: 'COMMERCIAL' | 'INDUSTRIAL'): boolean => {
    const ang = nearestRoadDir(cx, cy);
    const ux = Math.cos(ang);
    const uy = Math.sin(ang);
    for (const k of [1, 0.75, 0.55]) {
      const hw = (w * k) / 2;
      const hd = (d * k) / 2;
      const poly: Vec2Tuple[] = [
        [cx - ux * hw + uy * hd, cy - uy * hw - ux * hd],
        [cx + ux * hw + uy * hd, cy + uy * hw - ux * hd],
        [cx + ux * hw - uy * hd, cy + uy * hw + ux * hd],
        [cx - ux * hw - uy * hd, cy - uy * hw + ux * hd],
      ].map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
      if (!ok(poly, h)) continue;
      // 반시계 방향으로 (loadMap 규칙)
      const area = poly.reduce((s, p, i) => s + p[0] * poly[(i + 1) % 4][1] - poly[(i + 1) % 4][0] * p[1], 0);
      if (area < 0) poly.reverse();
      const nb: Building = { id: `gen-${++seq}`, kind, footprint: poly, heightM: Math.round(h * 10) / 10, generated: true };
      placed.push(nb);
      placedBoxes.push(box(nb, GAP_M));
      return true;
    }
    return false;
  };

  // 1) 배송 길목 위 고층: 도크 → 스테이션 직선을 따라 70m 마다, 옆으로 조금 비켜서 (드론이 사이로 돌아가게)
  for (const [ax, ay, bx, by] of corridors) {
    const len = Math.hypot(bx - ax, by - ay);
    const ux = (bx - ax) / len;
    const uy = (by - ay) / len;
    for (let t = 70; t < len - 70 && placed.length < max; t += 70) {
      const off = (rng.next() - 0.5) * 40;
      tryPlace(ax + ux * t - uy * off, ay + uy * t + ux * off, 18 + rng.next() * 8, 16 + rng.next() * 6, 62 + rng.next() * 50, 'COMMERCIAL');
    }
  }

  // 2) 나머지 빈 블록: 격자 칸을 섞어 한쪽부터 채우지 않게
  const cells: [number, number][] = [];
  for (let x = minX + GRID_M / 2; x < maxX; x += GRID_M) for (let y = minY + GRID_M / 2; y < maxY; y += GRID_M) cells.push([x, y]);
  for (let i = cells.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  for (const [gx, gy] of cells) {
    if (placed.length >= max) break;
    const cx = gx + (rng.next() - 0.5) * GRID_M * 0.5;
    const cy = gy + (rng.next() - 0.5) * GRID_M * 0.5;
    const downtown = corridorDist(cx, cy) < DOWNTOWN_M;
    const industrial = !downtown && aptDist(cx, cy) > INDUSTRIAL_FROM_APT_M && rng.next() < 0.75;
    const r = rng.next();
    let w: number;
    let d: number;
    let h: number;
    if (industrial) {
      // 창고·공장: 넓고 낮다
      w = 30 + rng.next() * 30;
      d = 20 + rng.next() * 18;
      h = r < 0.7 ? 8 + rng.next() * 10 : 14 + rng.next() * 11;
    } else {
      w = 14 + rng.next() * 16;
      d = 12 + rng.next() * 12;
      // 고층(55~115m)은 순항 고도 60m 보다 높아 드론이 사이로 돌아가거나 120m 로 넘어간다
      // 배송 길목(도심): 저층 30% · 중층 35% · 고층 35%, 그 밖: 저층 55% · 중층 30% · 고층 15%
      const [lo, mid] = downtown ? [0.3, 0.65] : [0.55, 0.85];
      h = r < lo ? 9 + rng.next() * 12 : r < mid ? 21 + rng.next() * 29 : 55 + rng.next() * 60;
    }
    tryPlace(cx, cy, w, d, h, industrial ? 'INDUSTRIAL' : 'COMMERCIAL');
  }
  return { ...map, buildings: [...map.buildings, ...placed] };
}
