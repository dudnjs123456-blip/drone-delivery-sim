/**
 * 가구 발코니 도크: 주문한 가구의 층·벽면에 붙은 도크 위치를 정한다.
 *
 * 비행: 순항 → 진입점 상공 → 진입점(도크 높이, 벽에서 standoff)까지 수직 하강
 *      → 벽 쪽으로 다가가 도크 투입 → 진입점으로 물러나 상승 → 복귀.
 * 수직 구간이 다른 건물과 경로 탐색 여유(buildingClearanceM) 이상 떨어진 벽면만 고른다.
 */
import type { SimConfig } from '../config';
import { distanceToPolygon } from '../pathfinding/obstacles';
import type { BalconyDock, Building, MapData, Vec3 } from '../types';
import type { Rng } from '../util/rng';
import { floorsOf } from './lastMile';

/** 도크 높이: 그 층 바닥 + 1m (발코니 난간 높이쯤) */
export function balconyZ(cfg: SimConfig, floor: number): number {
  return (floor - 1) * cfg.lastMile.floorHeightM + 1;
}

/** 벽면 i (바닥 다각형 i → i+1 변): 시작점, 단위 방향, 길이, 바깥 법선 (다각형은 반시계 방향) */
export function facade(b: Building, i: number) {
  const [ax, ay] = b.footprint[i];
  const [bx, by] = b.footprint[(i + 1) % b.footprint.length];
  const len = Math.hypot(bx - ax, by - ay);
  const ux = (bx - ax) / len;
  const uy = (by - ay) / len;
  return { ax, ay, ux, uy, len, nx: uy, ny: -ux };
}

/** 이 벽면 앞 진입 기둥이 다른 건물·비행금지구역과 충분히 떨어져 있는지 */
function columnClear(map: MapData, cfg: SimConfig, self: Building, x: number, y: number, z: number): boolean {
  const pf = cfg.pathfinding;
  const { minX, minY, maxX, maxY } = map.bounds;
  if (x < minX + 5 || x > maxX - 5 || y < minY + 5 || y > maxY - 5) return false;
  for (const o of map.buildings) {
    if (o.id === self.id) continue;
    // 진입 높이보다 충분히 낮은 건물은 위로 지나가므로 상관없다
    if (o.heightM + pf.verticalClearanceM <= z) continue;
    if (distanceToPolygon(x, y, o.footprint) < pf.buildingClearanceM) return false;
  }
  for (const nz of map.noFlyZones) {
    if (nz.maxZ < z) continue;
    if (Math.hypot(x - nz.center.x, y - nz.center.y) < nz.radiusM + pf.noFlyMarginM) return false;
  }
  return true;
}

/** 쓸 수 있는 벽면 (모서리 여유를 빼고도 남는 변, 진입 기둥이 비어 있는 변) */
export function usableSides(map: MapData, cfg: SimConfig, b: Building, z: number): number[] {
  const c = cfg.lastMile.balcony;
  const out: number[] = [];
  for (let i = 0; i < b.footprint.length; i++) {
    const f = facade(b, i);
    if (f.len < 2 * c.cornerMarginM + 1) continue;
    // 변의 양 끝 쪽과 가운데 진입점이 모두 비어 있어야 그 벽면을 쓴다
    const ok = [c.cornerMarginM, f.len / 2, f.len - c.cornerMarginM].every((t) =>
      columnClear(map, cfg, b, f.ax + f.ux * t + f.nx * c.standoffM, f.ay + f.uy * t + f.ny * c.standoffM, z),
    );
    if (ok) out.push(i);
  }
  return out;
}

/** 가구 하나를 골라 발코니 도크를 만든다. 도크를 달 수 없는 동(저층만 있음, 쓸 벽면 없음)이면 null */
export function pickBalcony(map: MapData, cfg: SimConfig, b: Building, rng: Rng): BalconyDock | null {
  const c = cfg.lastMile.balcony;
  // 순항 고도가 진입 높이 + 수직 여유 위여야 하므로, 고도 제한(150m) 안에서 닿는 층까지만 도크를 단다
  const reach = Math.floor((cfg.altitude.maxM - cfg.pathfinding.verticalClearanceM - cfg.pathfinding.layerHeightM - 1) / cfg.lastMile.floorHeightM) + 1;
  const floors = Math.min(floorsOf(cfg, b), reach);
  if (floors < c.minFloor) return null;
  const floor = c.minFloor + rng.int(floors - c.minFloor + 1);
  const z = balconyZ(cfg, floor);
  const sides = usableSides(map, cfg, b, z);
  if (!sides.length) return null;
  // 긴 벽면일수록 가구가 많다
  const lens = sides.map((i) => facade(b, i).len);
  let r = rng.next() * lens.reduce((a, x) => a + x, 0);
  let k = 0;
  while (k < sides.length - 1 && r > lens[k]) r -= lens[k++];
  const side = sides[k];
  const f = facade(b, side);
  const t = c.cornerMarginM + rng.next() * (f.len - 2 * c.cornerMarginM);
  const at = (along: number, off: number): Vec3 => ({ x: f.ax + f.ux * along + f.nx * off, y: f.ay + f.uy * along + f.ny * off, z });
  return {
    buildingId: b.id,
    floor,
    side,
    point: at(t, c.wallOffsetM),
    approach: at(t, c.standoffM),
    anchor: at(f.len / 2, c.standoffM),
    facadeKey: `facade:${b.id}#${side}`,
  };
}
