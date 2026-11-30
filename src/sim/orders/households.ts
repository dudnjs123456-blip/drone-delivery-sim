/**
 * 가구 목록: 아파트 동마다 층 × 호로 집을 만들고, 집마다 발코니 도크 위치를 고정한다.
 * 지도와 설정만으로 정해지는 순수 계산이라 엔진과 화면이 같은 결과를 쓴다 (주문마다 무작위로 뽑지 않는다).
 *
 * - 한 층의 호수: 가장 긴 벽 길이 ÷ 10m (2~6호)
 * - 도크 위치: 그 층에서 쓸 수 있는 벽면(진입 기둥이 다른 건물과 떨어진 면)에 호를 고르게 나눠 붙인다
 * - 도크를 단 집: 집마다 고정된 0~1 값(u)이 보급률보다 작으면 단 것으로 본다 → 보급률을 올리면 단 집이 늘기만 한다
 */
import type { SimConfig } from '../config';
import type { BalconyDock, Building, MapData } from '../types';
import { balconyZ, facade, usableSides } from './balcony';
import { floorsOf } from './lastMile';

export interface Household {
  /** 예: apt-107-1203 */
  id: string;
  buildingId: string;
  floor: number;
  /** 층 안 번호 1~ */
  unit: number;
  /** 예: 107동 1203호 */
  label: string;
  /** 고정 난수 0~1: 보급률보다 작으면 도크를 단 집 */
  u: number;
  /** 달 수 있는 도크 (달 수 없는 집이면 null) */
  dock: BalconyDock | null;
  /** 도크를 달 수 없는 이유 */
  noDockReason: string | null;
}

/** 문자열 → 0~1 고정 난수 (FNV-1a) */
function hash01(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ((h >>> 0) % 1_000_003) / 1_000_003;
}

export function unitsPerFloor(b: Building): number {
  let longest = 0;
  for (let i = 0; i < b.footprint.length; i++) longest = Math.max(longest, facade(b, i).len);
  return Math.max(2, Math.min(6, Math.round(longest / 10)));
}

/** 고도 제한 안에서 도크가 닿는 가장 높은 층 */
export function highestDockFloor(cfg: SimConfig): number {
  return Math.floor((cfg.altitude.maxM - cfg.pathfinding.verticalClearanceM - cfg.pathfinding.layerHeightM - 1) / cfg.lastMile.floorHeightM) + 1;
}

function buildingHouseholds(map: MapData, cfg: SimConfig, b: Building): Household[] {
  const c = cfg.lastMile.balcony;
  const floors = floorsOf(cfg, b);
  const units = unitsPerFloor(b);
  const reach = highestDockFloor(cfg);
  const short = (b.name ?? b.id).replace(/동$/, '');
  const out: Household[] = [];
  for (let floor = 1; floor <= floors; floor++) {
    const z = balconyZ(cfg, floor);
    const sides = floor >= c.minFloor && floor <= reach ? usableSides(map, cfg, b, z) : [];
    // 쓸 수 있는 벽면들을 이어 붙인 길이 위에 호를 고르게 둔다
    const segs = sides.map((i) => ({ i, f: facade(b, i), use: facade(b, i).len - 2 * c.cornerMarginM }));
    const total = segs.reduce((s, x) => s + x.use, 0);
    for (let unit = 1; unit <= units; unit++) {
      const id = `${b.id}-${floor}${String(unit).padStart(2, '0')}`;
      const label = `${short}동 ${floor}${String(unit).padStart(2, '0')}호`;
      let dock: BalconyDock | null = null;
      let reason: string | null = null;
      if (floor < c.minFloor) reason = `저층(${c.minFloor - 1}층 이하)은 도크를 달지 않음`;
      else if (floor > reach) reason = `고도 제한(${cfg.altitude.maxM}m) 안에서 닿지 않는 층`;
      else if (!segs.length) reason = '벽면 앞이 다른 건물과 가까워 진입할 수 없음';
      else {
        let s = ((unit - 0.5) / units) * total;
        let k = 0;
        while (k < segs.length - 1 && s > segs[k].use) s -= segs[k++].use;
        const { i, f } = segs[k];
        const t = c.cornerMarginM + Math.min(s, segs[k].use);
        const at = (along: number, off: number) => ({ x: f.ax + f.ux * along + f.nx * off, y: f.ay + f.uy * along + f.ny * off, z });
        dock = { buildingId: b.id, floor, side: i, point: at(t, c.wallOffsetM), approach: at(t, c.standoffM), anchor: at(f.len / 2, c.standoffM), facadeKey: `facade:${b.id}#${i}` };
      }
      out.push({ id, buildingId: b.id, floor, unit, label, u: hash01(id), dock, noDockReason: reason });
    }
  }
  return out;
}

const cache = new WeakMap<MapData, Map<string, Household[]>>();

/** 동의 가구 목록 (층 순, 호 순). 지도마다 한 번 계산해 둔다 */
export function householdsOf(map: MapData, cfg: SimConfig, buildingId: string): Household[] {
  let m = cache.get(map);
  if (!m) cache.set(map, (m = new Map()));
  let list = m.get(buildingId);
  if (!list) {
    const b = map.buildings.find((x) => x.id === buildingId && x.kind === 'APARTMENT');
    list = b ? buildingHouseholds(map, cfg, b) : [];
    m.set(buildingId, list);
  }
  return list;
}

export function findHousehold(map: MapData, cfg: SimConfig, id: string): Household | undefined {
  const b = map.buildings.find((x) => id.startsWith(`${x.id}-`));
  return b ? householdsOf(map, cfg, b.id).find((h) => h.id === id) : undefined;
}

/** 이 보급률에서 도크를 단 집인지 */
export function hasDock(h: Household, share: number): boolean {
  return !!h.dock && h.u < share;
}
