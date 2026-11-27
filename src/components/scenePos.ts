/**
 * 화면에 그릴 위치 계산 (드론·직원). 3D 장면과 카메라가 같은 값을 쓰도록 한 곳에 둔다.
 * - 드론: 50ms 스텝 사이 보간 + 격납고 ↔ 패드 지상 이동(taxi) 애니메이션
 * - 직원: 운반 경로를 따라 진행률만큼
 * - 배송원: 스테이션 → 동 출입구 지상 경로를 따라 진행률만큼
 */
import { defaultConfig } from '@/sim/config';
import { defaultMap } from '@/sim/map/defaultMap';
import { type RunnerState, pointAlongRunnerPath, runnerPath } from '@/sim/orders/firstMile';
import { type CourierState, courierPath } from '@/sim/orders/lastMile';
import type { Drone, Vec3 } from '@/sim/types';
import { engine, runner } from '@/store/simStore';

const DT = defaultConfig.time.fixedDtSec;

/** 스텝 사이까지 보간한 시뮬레이션 시각 (s) */
export function simTimeNow(): number {
  return engine.getSnapshot().time + runner.alpha * DT;
}

const smooth = (f: number) => f * f * (3 - 2 * f);

export function droneDisplayPos(d: Drone, out: Vec3 = { x: 0, y: 0, z: 0 }): Vec3 {
  const tx = d.taxi;
  if (tx) {
    const t = simTimeNow();
    if (t < tx.end) {
      const f = smooth(Math.min(1, Math.max(0, (t - tx.start) / Math.max(1e-6, tx.end - tx.start))));
      out.x = tx.from.x + (tx.to.x - tx.from.x) * f;
      out.y = tx.from.y + (tx.to.y - tx.from.y) * f;
      out.z = tx.from.z + (tx.to.z - tx.from.z) * f;
      return out;
    }
  }
  return runner.interpolatedPosition(d, out);
}

const pathCache = new Map<string, Vec3[]>();
/** 가게 → 도크 운반 경로 (dockId 를 주면 그 도크까지: 드론 스루 덤웨이터) */
export function storeRunnerPath(storeId: string, dockId?: string): Vec3[] {
  const key = `${storeId}>${dockId ?? ''}`;
  let p = pathCache.get(key);
  if (!p) {
    const st = defaultMap.stores.find((s) => s.id === storeId)!;
    p = runnerPath(defaultMap, st, dockId ?? st.dockId);
    pathCache.set(key, p);
  }
  return p;
}

/** 직원 위치와 이동 중인지 */
export function runnerDisplayPos(r: RunnerState): { pos: Vec3; moving: boolean } {
  const step = simTimeNow() / DT;
  const span = Math.max(1, r.endStep - r.startStep);
  const f = r.phase === 'IDLE' ? 0 : Math.min(1, Math.max(0, (step - r.startStep) / span));
  return { pos: pointAlongRunnerPath(storeRunnerPath(r.storeId, r.dockId), r.phase === 'BACK' ? 1 - f : f), moving: r.phase !== 'IDLE' && f < 1 };
}

const courierPathCache = new Map<string, Vec3[]>();
function cachedCourierPath(stationId: string, buildingId: string): Vec3[] {
  const k = `${stationId}>${buildingId}`;
  let p = courierPathCache.get(k);
  if (!p) {
    p = courierPath(defaultMap, defaultMap.stations.find((s) => s.id === stationId)!, buildingId);
    courierPathCache.set(k, p);
  }
  return p;
}

/**
 * 배송원 위치: 쉴 때는 스테이션 옆에 나란히, 동으로 갈 때·돌아올 때는 지상 경로를 따라,
 * 동 안(엘리베이터·인계)에서는 보이지 않는다(visible=false).
 */
export function courierDisplayPos(c: CourierState, slot: number): { pos: Vec3; moving: boolean; visible: boolean } {
  const st = defaultMap.stations.find((s) => s.id === c.stationId)!;
  const home = { x: st.position.x + 10 + slot * 2.2, y: st.position.y - 12, z: 0 };
  if (c.phase === 'IDLE' || !c.buildingId) return { pos: home, moving: false, visible: true };
  const path = cachedCourierPath(c.stationId, c.buildingId);
  const end = path[path.length - 1];
  if (c.phase === 'IN_BUILDING') return { pos: { ...end }, moving: false, visible: false };
  const step = simTimeNow() / DT;
  const f = Math.min(1, Math.max(0, (step - c.startStep) / Math.max(1, c.endStep - c.startStep)));
  const g = c.phase === 'BACK' ? 1 - f : f;
  const a = path[0];
  return { pos: { x: a.x + (end.x - a.x) * g, y: a.y + (end.y - a.y) * g, z: 0 }, moving: f < 1, visible: true };
}

/** 스테이션에서 배송원을 기다리는 화물 더미 위치 */
export function stationPilePos(stationId: string): Vec3 {
  const st = defaultMap.stations.find((s) => s.id === stationId)!;
  return { x: st.position.x + 4, y: st.position.y - 12, z: 0 };
}
