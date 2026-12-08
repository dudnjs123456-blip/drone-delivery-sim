/**
 * 다중 시드 실험(M10)에서 찾은 문제의 회귀 테스트:
 * 갈 수 없는 발코니 주문 정체, 비상착륙 패드 교착·회수, 착륙 대기 칸 분산.
 */
import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../config';
import { defaultMap } from '../map/defaultMap';
import { householdsOf } from '../orders/households';
import type { Vec3 } from '../types';
import { LocalSimEngine } from './LocalSimEngine';

const DT = defaultConfig.time.fixedDtSec;
const run = (e: LocalSimEngine, sec: number, until?: () => boolean) => {
  for (let i = 0; i < Math.round(sec / DT); i++) {
    e.step(DT);
    if (until?.()) return;
  }
};
// 엔진 내부를 테스트에서만 들여다본다
type Internals = {
  pads: Map<string, Vec3[]>;
  balconyTargets: Map<string, { approach: Vec3 }>;
  stations: Map<string, { position: Vec3 }>;
  emergencyLandNearest(rt: unknown, why: string): void;
  candidateCache: Map<string, unknown>;
  runtimes: { drone: { id: string; phase: string; position: Vec3; swapUntil: number | null }; mission: unknown; slot: Vec3; recoverAt: number | null }[];
  padLock: Map<string, string>;
  padKey(p: Vec3): string;
  padWaitSpot(rt: unknown, pad: Vec3): Vec3;
};

describe('갈 수 없는 발코니', () => {
  it('발코니 진입점까지 경로가 없으면 계속 기다리지 않고 스테이션 배송으로 돌려 끝낸다', () => {
    const e = new LocalSimEngine();
    e.load(defaultMap, defaultConfig, 1);
    e.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale: 0 });
    e.dispatch({ type: 'SET_BALCONY_SHARE', share: 1 });
    const apt = defaultMap.buildings.find((b) => b.kind === 'APARTMENT')!;
    const hh = householdsOf(defaultMap, defaultConfig, apt.id).find((h) => h.dock)!;
    const res = e.dispatch({ type: 'CREATE_ORDER', destBuildingId: apt.id, householdId: hh.id });
    expect(res.ok).toBe(true);
    const id = (res as { orderId: string }).orderId;
    // 진입점을 비행금지구역 한가운데로 옮겨 경로가 없게 만든다 (실제 지도에서 주변 건물에 막힌 경우)
    const E = e as unknown as Internals;
    const nfz = defaultMap.noFlyZones[0] as unknown as { center: { x: number; y: number } };
    const blocked = { x: nfz.center.x, y: nfz.center.y, z: 10 };
    const tid = `bal:${id}`;
    E.balconyTargets.set(tid, { ...E.balconyTargets.get(tid)!, approach: blocked });
    E.pads.set(tid, [blocked]);
    E.stations.set(tid, { ...E.stations.get(tid)!, position: blocked });
    E.candidateCache.clear();
    const o = () => e.getSnapshot().orders.find((x) => x.id === id)!;
    run(e, 1800, () => o().status === 'DELIVERED');
    expect(o().status).toBe('DELIVERED');
    expect(o().dropoff).toBe('STATION');
    expect(o().mode).toBe('DRONE');
    expect(e.getSnapshot().balcony.unreachable).toBe(1);
  }, 60_000);
});

describe('비상착륙 패드', () => {
  it('다른 패드에 비상착륙한 드론은 회수 시간이 지나면 패드를 비우고 격납고로 돌아간다', () => {
    const e = new LocalSimEngine();
    e.load(defaultMap, defaultConfig, 1);
    e.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale: 0 });
    const res = e.dispatch({ type: 'FLY_MISSION', fromDockId: 'dock-c', toStationId: 'station-s' });
    const droneId = (res as { droneId: string }).droneId;
    const E = e as unknown as Internals;
    const rt = E.runtimes.find((r) => r.drone.id === droneId)!;
    // 스테이션 위에서 하강하기 시작할 때 비상착륙 → 가장 가까운 곳은 스테이션 패드 (홈 도크가 아니다)
    run(e, 900, () => rt.drone.phase === 'DESCEND');
    expect(rt.drone.phase).toBe('DESCEND');
    E.emergencyLandNearest(rt, '시험');
    run(e, 600, () => rt.drone.phase === 'FAILED');
    expect(rt.drone.phase).toBe('FAILED');
    expect(rt.recoverAt).not.toBeNull();
    expect([...E.padLock.values()]).toContain(droneId); // 회수 전까지 패드를 차지한다
    run(e, defaultConfig.drone.recoverSec + 1);
    expect(rt.drone.phase).toBe('IDLE');
    expect(rt.drone.position).toEqual(rt.slot);
    expect(rt.drone.swapUntil).not.toBeNull();
    expect([...E.padLock.values()]).not.toContain(droneId);
  }, 60_000);

  it('같은 패드를 기다리는 드론들은 서로 이격 거리 이상 떨어진 칸에서 기다린다', () => {
    const e = new LocalSimEngine();
    e.load(defaultMap, defaultConfig, 1);
    const E = e as unknown as Internals;
    const pad = { ...defaultMap.stations[0].position, z: defaultMap.stations[0].position.z };
    const spots: Vec3[] = [];
    const sep = defaultConfig.traffic.minSeparationM;
    for (const rt of E.runtimes.slice(0, 5)) {
      const p = E.padWaitSpot(rt, pad);
      spots.push(p);
      // 다음 드론이 이 칸을 보도록 대기 중으로 표시
      rt.mission = { padWait: p, padWaitKey: E.padKey(pad), progress: { stage: 'RETURN' } };
    }
    for (let i = 0; i < spots.length; i++) {
      expect(Math.hypot(spots[i].x - pad.x, spots[i].y - pad.y)).toBeGreaterThanOrEqual(20);
      for (let j = 0; j < i; j++) expect(Math.hypot(spots[i].x - spots[j].x, spots[i].y - spots[j].y, spots[i].z - spots[j].z)).toBeGreaterThanOrEqual(sep);
    }
  });
});
