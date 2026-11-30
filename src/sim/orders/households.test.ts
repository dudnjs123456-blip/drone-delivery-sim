import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../config';
import { LocalSimEngine } from '../engine/LocalSimEngine';
import { defaultMap } from '../map/defaultMap';
import { distanceToPolygon } from '../pathfinding/obstacles';
import { findHousehold, hasDock, householdsOf, unitsPerFloor } from './households';
import { floorsOf } from './lastMile';

const DT = defaultConfig.time.fixedDtSec;
const apts = defaultMap.buildings.filter((b) => b.kind === 'APARTMENT');

describe('가구 목록', () => {
  it('동마다 층 × 호, 집마다 도크 위치가 고정이고 같은 층 도크끼리 겹치지 않는다', () => {
    for (const b of apts) {
      const list = householdsOf(defaultMap, defaultConfig, b.id);
      expect(list).toHaveLength(floorsOf(defaultConfig, b) * unitsPerFloor(b));
      expect(new Set(list.map((h) => h.id)).size).toBe(list.length);
      // 다시 불러도 같은 위치 (주문마다 바뀌지 않는다)
      expect(householdsOf(defaultMap, defaultConfig, b.id)).toBe(list);
      for (const h of list) {
        if (h.floor < defaultConfig.lastMile.balcony.minFloor) {
          expect(h.dock).toBeNull();
          expect(h.noDockReason).toContain('저층');
          continue;
        }
        if (!h.dock) continue;
        expect(h.dock.floor).toBe(h.floor);
        expect(distanceToPolygon(h.dock.point.x, h.dock.point.y, b.footprint)).toBeCloseTo(defaultConfig.lastMile.balcony.wallOffsetM, 1);
      }
      for (let f = 4; f <= 6; f++) {
        const pts = list.filter((h) => h.floor === f && h.dock).map((h) => h.dock!.point);
        for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) expect(Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y)).toBeGreaterThan(3);
      }
    }
  });

  it('보급률을 올리면 도크를 단 집이 늘기만 한다 (이미 단 집은 그대로)', () => {
    const all = apts.flatMap((b) => householdsOf(defaultMap, defaultConfig, b.id));
    const at = (s: number) => new Set(all.filter((h) => hasDock(h, s)).map((h) => h.id));
    const a = at(0.3);
    const b = at(0.6);
    for (const id of a) expect(b.has(id)).toBe(true);
    expect(b.size).toBeGreaterThan(a.size);
    expect(at(0).size).toBe(0);
  });
});

describe('집에서 주문', () => {
  const b = 'apt-107';
  const list = householdsOf(defaultMap, defaultConfig, b);

  it('도크를 단 집은 그 집 발코니 도크로 바로 배송한다', () => {
    const h = list.find((x) => x.floor === 20 && x.dock)!;
    const e = new LocalSimEngine();
    e.load(defaultMap, defaultConfig, 1);
    e.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale: 0 });
    e.dispatch({ type: 'SET_BALCONY_SHARE', share: 1 });
    e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-cafe', householdId: h.id });
    const o = e.getSnapshot().orders[0];
    expect(o.household).toMatchObject({ id: h.id, floor: 20, hasDock: true });
    expect(o.dropoff).toBe('BALCONY');
    expect(o.balcony!.point).toEqual(h.dock!.point);
    for (let i = 0; i < 900 / DT && o.status !== 'DELIVERED'; i++) e.step(DT);
    expect(o.status).toBe('DELIVERED');
  }, 30_000);

  it('도크가 없는 집은 스테이션에 내려 배송원이 그 층까지 올라간다', () => {
    const h = list.find((x) => x.floor === 15)!;
    const e = new LocalSimEngine();
    e.load(defaultMap, defaultConfig, 1);
    e.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale: 0 });
    e.dispatch({ type: 'SET_BALCONY_SHARE', share: 0 });
    e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-cafe', householdId: h.id });
    const o = e.getSnapshot().orders[0];
    expect(o.household?.hasDock).toBe(false);
    expect(o.dropoff).toBe('STATION');
    let floor = 0;
    for (let i = 0; i < 1500 / DT && o.status !== 'DELIVERED'; i++) {
      e.step(DT);
      const c = e.getSnapshot().couriers.find((x) => x.orderIds.includes(o.id));
      if (c) floor = c.floor;
    }
    expect(o.status).toBe('DELIVERED');
    expect(floor).toBe(15);
  }, 30_000);

  it('없는 집이면 거절한다', () => {
    const e = new LocalSimEngine();
    e.load(defaultMap, defaultConfig, 1);
    expect(e.dispatch({ type: 'CREATE_ORDER', householdId: 'apt-107-9999' }).ok).toBe(false);
    expect(findHousehold(defaultMap, defaultConfig, list[0].id)).toBe(list[0]);
  });
});
