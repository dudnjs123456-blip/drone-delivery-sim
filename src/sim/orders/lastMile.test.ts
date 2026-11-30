import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../config';
import { LocalSimEngine } from '../engine/LocalSimEngine';
import { defaultMap } from '../map/defaultMap';
import { courierPath, floorsOf, inBuildingSec, rideSec, takeBatch, walkSec } from './lastMile';

const DT = defaultConfig.time.fixedDtSec;
const LM = defaultConfig.lastMile;

function engine(seed = 1) {
  const e = new LocalSimEngine();
  e.load(defaultMap, defaultConfig, seed);
  // 가게 공정은 즉시로 (라스트 마일은 배율과 무관하게 실제 시간)
  e.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale: 0 });
  // 이 파일은 스테이션 → 문 앞(배송원)을 본다
  e.dispatch({ type: 'SET_BALCONY_SHARE', share: 0 });
  return e;
}
const run = (e: LocalSimEngine, sec: number, each?: () => boolean | void) => {
  for (let i = 0; i < Math.round(sec / DT); i++) {
    e.step(DT);
    if (each?.()) return;
  }
};

describe('라스트 마일 계산', () => {
  it('대기열 맨 앞 주문의 동으로 가는 주문만, 도착 순서대로 최대 묶음 수까지 고른다', () => {
    const dest: Record<string, string> = { a: 'apt-101', b: 'apt-102', c: 'apt-101', d: 'apt-101', e: 'apt-101' };
    const q = ['a', 'b', 'c', 'd', 'e'];
    const batch = takeBatch(q, (id) => dest[id], 3);
    expect(batch).toEqual({ buildingId: 'apt-101', orderIds: ['a', 'c', 'd'] });
    expect(q).toEqual(['b', 'e']);
    expect(takeBatch([], (id) => dest[id], 3)).toBeNull();
  });

  it('동 안 시간 = 엘리베이터 대기 + 최고층 상승 + 인계 × 건수, 그다음 하강', () => {
    const t = inBuildingSec(defaultConfig, 21, 2, 40);
    const ride = rideSec(defaultConfig, 21);
    expect(ride).toBeCloseTo((20 * LM.floorHeightM) / LM.elevatorSpeedMs);
    expect(t.deliver).toBeCloseTo(40 + ride + 2 * LM.handoffSec);
    expect(t.total).toBeCloseTo(t.deliver + ride);
    expect(rideSec(defaultConfig, 1)).toBe(0);
  });

  it('배송원 경로는 스테이션에서 목적 동 외벽(1층)까지 지상으로 간다', () => {
    for (const st of defaultMap.stations) {
      for (const bid of st.servesBuildingIds) {
        const p = courierPath(defaultMap, st, bid);
        expect(p[0]).toMatchObject({ x: st.position.x, y: st.position.y, z: 0 });
        expect(p[p.length - 1].z).toBe(0);
        // 단지 안이라 걸어서 10분 안쪽
        expect(walkSec(defaultConfig, p)).toBeLessThan(600);
      }
    }
    const b = defaultMap.buildings.find((x) => x.id === 'apt-101')!;
    expect(floorsOf(defaultConfig, b)).toBe(Math.floor(b.heightM / LM.floorHeightM));
  });
});

describe('엔진: 스테이션 → 문 앞 인계', () => {
  it('착륙한 주문은 스테이션 대기 → 배송원 인계 → 완료 순서로, 구간 시간이 모델과 맞는다', () => {
    const e = engine();
    e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-cafe', destBuildingId: 'apt-109' });
    const o = e.getSnapshot().orders[0];
    const seen: string[] = [];
    run(e, 1500, () => {
      if (seen.at(-1) !== o.status) seen.push(o.status);
      return o.status === 'DELIVERED';
    });
    expect(seen.slice(-3)).toEqual(['AT_STATION', 'LAST_MILE', 'DELIVERED']);
    const t = o.t;
    expect(t.courierPickup! - t.landed!).toBeLessThan(1);
    const station = defaultMap.stations.find((s) => s.id === o.stationId)!;
    const b = defaultMap.buildings.find((x) => x.id === 'apt-109')!;
    const walk = walkSec(defaultConfig, courierPath(defaultMap, station, 'apt-109'));
    const lm = t.delivered! - t.courierPickup!;
    // 걷기 + 엘리베이터 대기(최소~최대) + 상승(1층~최고층) + 인계 1건
    expect(lm).toBeGreaterThanOrEqual(walk + LM.elevatorWaitMinSec + LM.handoffSec - 2 * DT);
    expect(lm).toBeLessThanOrEqual(walk + LM.elevatorWaitMaxSec + rideSec(defaultConfig, floorsOf(defaultConfig, b)) + LM.handoffSec + 2 * DT);
    // 배송원은 다시 스테이션으로 돌아와 쉰다
    run(e, 600, () => e.getSnapshot().couriers.every((c) => c.phase === 'IDLE'));
    expect(e.getSnapshot().couriers.every((c) => c.phase === 'IDLE')).toBe(true);
  });

  it('배송원 수보다 많이 착륙하면 대기열이 생기고, 바쁜 배송원은 정원을 넘지 않는다', () => {
    const e = engine(2);
    // 남측 스테이션이 맡는 동으로 한꺼번에
    const south = defaultMap.stations.find((s) => s.id === 'station-s')!;
    const dests = south.servesBuildingIds;
    for (let i = 0; i < 10; i++) e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-chicken', destBuildingId: dests[i % dests.length] });
    let maxBusy = 0;
    let maxQueue = 0;
    let maxCarry = 0;
    run(e, 2400, () => {
      const s = e.getSnapshot();
      const cs = s.couriers.filter((c) => c.stationId === 'station-s');
      maxBusy = Math.max(maxBusy, cs.filter((c) => c.phase !== 'IDLE').length);
      maxCarry = Math.max(maxCarry, ...cs.map((c) => c.orderIds.length));
      maxQueue = Math.max(maxQueue, s.stationQueues.find((q) => q.stationId === 'station-s')!.queue.length);
      return s.orders.every((o) => o.status === 'DELIVERED');
    });
    const s = e.getSnapshot();
    expect(s.orders.every((o) => o.status === 'DELIVERED')).toBe(true);
    expect(maxBusy).toBe(south.couriers);
    expect(maxQueue).toBeGreaterThan(0);
    expect(maxCarry).toBeLessThanOrEqual(LM.batchMax);
    // 스테이션 대기는 배송원이 모자랄 때만 생긴다
    expect(s.orders.some((o) => o.t.courierPickup! - o.t.landed! > 10)).toBe(true);
  }, 30_000);

  it('같은 동으로 가는 주문은 묶어서 한 번에 인계한다', () => {
    const e = engine(3);
    for (let i = 0; i < 6; i++) e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-chicken', destBuildingId: 'apt-108' });
    let together = 0;
    run(e, 2400, () => {
      const s = e.getSnapshot();
      for (const c of s.couriers) together = Math.max(together, c.orderIds.length);
      return s.orders.every((o) => o.status === 'DELIVERED');
    });
    const s = e.getSnapshot();
    expect(s.orders.every((o) => o.status === 'DELIVERED')).toBe(true);
    expect(together).toBeGreaterThan(1);
    // 묶음으로 나른 주문은 인계 시각이 같다
    const byTime = new Map<number, number>();
    for (const o of s.orders) byTime.set(o.t.delivered!, (byTime.get(o.t.delivered!) ?? 0) + 1);
    expect(Math.max(...byTime.values())).toBeGreaterThan(1);
  }, 30_000);

  it('스테이션에 내려놓은 뒤 드론이 추락해도 주문은 배송원이 끝까지 배달한다', () => {
    const e = engine(4);
    e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-cafe', destBuildingId: 'apt-101' });
    const o = e.getSnapshot().orders[0];
    run(e, 900, () => o.status === 'AT_STATION' || o.status === 'LAST_MILE');
    expect(['AT_STATION', 'LAST_MILE']).toContain(o.status);
    // 복귀 중 배터리 급감 → 비상착륙/추락이어도 이미 내려놓은 주문은 실패가 아니다
    e.dispatch({ type: 'INJECT_HAZARD', spec: { kind: 'BATTERY_DROP', droneId: o.droneId!, toPercent: 1 } });
    run(e, 900, () => o.status === 'DELIVERED');
    expect(o.status).toBe('DELIVERED');
  });
});
