import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../config';
import { LocalSimEngine } from '../engine/LocalSimEngine';
import { defaultMap } from '../map/defaultMap';
import { distanceToPolygon } from '../pathfinding/obstacles';
import type { OrderStatus } from '../types';
import { pointInPolygon } from '../util/geometry';
import { Rng } from '../util/rng';
import { balconyZ, pickBalcony } from './balcony';
import { householdsOf } from './households';
import { floorsOf } from './lastMile';

/** 도크를 달 수 있는 집 (층이 높은 순) */
const dockable = (bid: string) => householdsOf(defaultMap, defaultConfig, bid).filter((h) => h.dock).sort((a, b) => b.floor - a.floor);

const DT = defaultConfig.time.fixedDtSec;
const bc = defaultConfig.lastMile.balcony;
const apartments = defaultMap.buildings.filter((b) => b.kind === 'APARTMENT');

function engine(share: number, seed = 1) {
  const e = new LocalSimEngine();
  e.load(defaultMap, defaultConfig, seed);
  e.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale: 0 });
  e.dispatch({ type: 'SET_BALCONY_SHARE', share });
  return e;
}
const run = (e: LocalSimEngine, sec: number, each?: () => boolean | void) => {
  for (let i = 0; i < Math.round(sec / DT); i++) {
    e.step(DT);
    if (each?.()) return;
  }
};

describe('발코니 도크 위치', () => {
  it('그 층 높이의 벽 바로 바깥에 있고, 진입점은 벽에서 standoff 떨어져 다른 건물과 여유가 있다', () => {
    const rng = new Rng(7);
    for (const b of apartments) {
      for (let k = 0; k < 20; k++) {
        const d = pickBalcony(defaultMap, defaultConfig, b, rng);
        expect(d).not.toBeNull();
        expect(d!.floor).toBeGreaterThanOrEqual(bc.minFloor);
        expect(d!.floor).toBeLessThanOrEqual(floorsOf(defaultConfig, b));
        // 고도 제한 안에서 닿는 층 (진입 높이 + 수직 여유 + 한 층 ≤ 150m)
        expect(d!.approach.z + defaultConfig.pathfinding.verticalClearanceM + defaultConfig.pathfinding.layerHeightM).toBeLessThanOrEqual(defaultConfig.altitude.maxM);
        expect(d!.point.z).toBeCloseTo(balconyZ(defaultConfig, d!.floor));
        expect(d!.point.z).toBeLessThan(b.heightM);
        // 도크는 건물 밖, 벽에서 wallOffset, 진입점은 standoff
        expect(pointInPolygon(d!.point.x, d!.point.y, b.footprint)).toBe(false);
        expect(distanceToPolygon(d!.point.x, d!.point.y, b.footprint)).toBeCloseTo(bc.wallOffsetM, 1);
        expect(distanceToPolygon(d!.approach.x, d!.approach.y, b.footprint)).toBeCloseTo(bc.standoffM, 1);
        for (const o of defaultMap.buildings) {
          if (o.id === b.id || o.heightM + defaultConfig.pathfinding.verticalClearanceM <= d!.approach.z) continue;
          expect(distanceToPolygon(d!.approach.x, d!.approach.y, o.footprint)).toBeGreaterThanOrEqual(defaultConfig.pathfinding.buildingClearanceM);
        }
      }
    }
  });
});

describe('발코니 직배송', () => {
  it('보급률 100%: 스테이션을 거치지 않고 도크 앞에서 투입하고, 물러나며 배송 완료', () => {
    const e = engine(1);
    e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-cafe', householdId: dockable('apt-107')[10].id });
    const o = e.getSnapshot().orders[0];
    expect(o.dropoff).toBe('BALCONY');
    const seen: OrderStatus[] = [o.status];
    let atDock = Infinity;
    let hoverZ = NaN;
    run(e, 900, () => {
      if (seen.at(-1) !== o.status) seen.push(o.status);
      const d = o.droneId ? e.getSnapshot().drones.find((x) => x.id === o.droneId) : undefined;
      if (d && d.phase === 'LANDED') {
        atDock = Math.min(atDock, Math.hypot(d.position.x - o.balcony!.point.x, d.position.y - o.balcony!.point.y, d.position.z - o.balcony!.point.z));
        hoverZ = d.position.z;
      }
      return o.status === 'DELIVERED';
    });
    expect(seen).toEqual(['KITCHEN_QUEUE', 'COOKING', 'PACKING', 'TO_DOCK', 'WAITING_DRONE', 'LOADING', 'IN_FLIGHT', 'LAST_MILE', 'DELIVERED']);
    // 투입은 공중에서 (지상 스테이션이 아니라 그 층 높이)
    expect(atDock).toBeLessThan(1);
    expect(hoverZ).toBeGreaterThan(bc.minFloor * defaultConfig.lastMile.floorHeightM - 3);
    // 투입 시간만큼 걸린다
    expect(o.t.delivered! - o.t.landed!).toBeCloseTo(bc.dropSec, 0);
    expect(e.getSnapshot().stationQueues.every((q) => q.queue.length === 0)).toBe(true);
  });

  it('고층(105m 동 꼭대기 층 근처)도 순항 고도를 높여 배송한다', () => {
    const e = engine(1, 3);
    for (const h of dockable('apt-113').slice(0, 6)) e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-chicken', householdId: h.id });
    const os = e.getSnapshot().orders;
    run(e, 1500, () => os.every((o) => o.status === 'DELIVERED'));
    expect(os.every((o) => o.status === 'DELIVERED' && o.dropoff === 'BALCONY')).toBe(true);
    expect(e.getSnapshot().traffic.violationEvents).toBe(0);
  }, 30_000);

  it('보급률 50%면 대략 절반, 0%면 모두 스테이션', () => {
    const half = engine(0.5);
    for (let i = 0; i < 200; i++) half.dispatch({ type: 'CREATE_ORDER' });
    const n = half.getSnapshot().orders.filter((o) => o.dropoff === 'BALCONY').length;
    expect(n).toBeGreaterThan(70);
    expect(n).toBeLessThan(130);
    const none = engine(0);
    for (let i = 0; i < 50; i++) none.dispatch({ type: 'CREATE_ORDER' });
    expect(none.getSnapshot().orders.every((o) => o.dropoff === 'STATION')).toBe(true);
  });

  it('같은 벽면은 한 번에 한 대만 쓰고, 몰려도 이격을 지킨다', () => {
    const e = engine(1, 2);
    for (const h of dockable('apt-106').slice(0, 10)) e.dispatch({ type: 'CREATE_ORDER', householdId: h.id });
    const os = e.getSnapshot().orders;
    let overlap = 0;
    run(e, 1500, () => {
      const s = e.getSnapshot();
      const at = s.drones.filter((d) => d.phase === 'LANDED' && d.orderId).map((d) => os.find((o) => o.id === d.orderId)!);
      const keys = at.filter((o) => o?.balcony).map((o) => o.balcony!.facadeKey);
      if (new Set(keys).size < keys.length) overlap++;
      return os.every((o) => o.status === 'DELIVERED');
    });
    expect(overlap).toBe(0);
    expect(os.every((o) => o.status === 'DELIVERED')).toBe(true);
    expect(e.getSnapshot().traffic.violationEvents).toBe(0);
  }, 30_000);

  it('진입점 바람이 기준을 넘으면 스테이션 배송으로 돌린다', () => {
    const e = engine(1);
    e.dispatch({ type: 'SET_WEATHER', weather: { windFromDeg: 270, windMeanMs: 8, gustiness: 0.5 }, rampSec: 0 });
    e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-cafe', householdId: dockable('apt-103')[0].id });
    const o = e.getSnapshot().orders[0];
    run(e, 5);
    expect(o.dropoff).toBe('STATION');
    expect(e.getSnapshot().balcony.fallbacks).toBe(1);
  });
});
