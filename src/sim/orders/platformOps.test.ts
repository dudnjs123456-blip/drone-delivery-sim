import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../config';
import { LocalSimEngine } from '../engine/LocalSimEngine';
import { defaultMap } from '../map/defaultMap';
import { demandFactor } from './platform';

const DT = defaultConfig.time.fixedDtSec;
const run = (e: LocalSimEngine, sec: number) => {
  for (let i = 0; i < Math.round(sec / DT); i++) e.step(DT);
};
function engine(size = 20) {
  const e = new LocalSimEngine();
  e.load(defaultMap, defaultConfig, 1);
  e.dispatch({ type: 'SET_FLEET_SIZE', size });
  e.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale: 0 });
  return e;
}

describe('배달앱 연동 주문', () => {
  it('시간대 수요: 점심·저녁이 가장 많고 새벽은 거의 없다', () => {
    expect(demandFactor(12)).toBeCloseTo(1);
    expect(demandFactor(18.5)).toBeGreaterThan(0.9);
    expect(demandFactor(4)).toBeLessThan(0.05);
  });

  it('점심 피크: 앱 주문이 집 단위로 계속 들어오고, 약속 시간·앱·메뉴가 붙는다', () => {
    const e = engine();
    e.dispatch({ type: 'SET_PLATFORM_FEED', on: true, peakPerMin: 6, startHour: 12 });
    run(e, 600);
    const s = e.getSnapshot();
    const os = s.orders.filter((o) => o.platform);
    expect(os.length).toBeGreaterThan(35);
    expect(os.length).toBeLessThan(90);
    expect(s.platform.received).toBe(os.length);
    for (const o of os) {
      expect(o.household).toBeDefined();
      expect(['A', 'B', 'C']).toContain(o.platform!.app);
      expect(o.platform!.promisedAt).toBeGreaterThan(o.t.created + 25 * 60);
    }
    expect(s.traffic.violationEvents).toBe(0);
    // 새벽 4시는 거의 안 들어온다
    const n = engine();
    n.dispatch({ type: 'SET_PLATFORM_FEED', on: true, peakPerMin: 6, startHour: 4 });
    run(n, 600);
    expect(n.getSnapshot().orders.length).toBeLessThan(5);
  }, 60_000);
});

describe('관제 지시', () => {
  it('운용 드론 20대로 배치된다 (가게 전속 + 공유)', () => {
    const e = engine(20);
    const ds = e.getSnapshot().drones;
    expect(ds).toHaveLength(20);
    expect(e.getSnapshot().fleetSize).toBe(20);
    expect(ds.filter((d) => d.role === 'SHARED').length).toBe(20 - ds.filter((d) => d.role === 'STORE').length);
    // HUB 방식도 격납고 안에 20대
    const h = new LocalSimEngine();
    h.load(defaultMap, { ...defaultConfig, fleet: { ...defaultConfig.fleet, mode: 'HUB' } }, 1);
    h.dispatch({ type: 'SET_FLEET_SIZE', size: 20 });
    expect(h.getSnapshot().drones).toHaveLength(20);
  });

  it('정지·재개, 즉시 복귀, 정비 입고(배정 제외)', () => {
    const e = engine();
    e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-cafe', destBuildingId: 'apt-101' });
    const o = e.getSnapshot().orders[0];
    let d = () => e.getSnapshot().drones.find((x) => x.id === o.droneId)!;
    for (let i = 0; i < 1200 && !(o.droneId && d().phase === 'CRUISE'); i++) run(e, 1);
    expect(d().phase).toBe('CRUISE');
    expect(e.dispatch({ type: 'DRONE_COMMAND', droneId: d().id, action: 'HOLD' }).ok).toBe(true);
    run(e, 5);
    expect(d().phase).toBe('HOLD');
    expect(Math.hypot(d().velocity.x, d().velocity.y)).toBeLessThan(1);
    expect(e.dispatch({ type: 'DRONE_COMMAND', droneId: d().id, action: 'RESUME' }).ok).toBe(true);
    run(e, 3);
    expect(d().phase).toBe('CRUISE');
    const id = d().id;
    e.dispatch({ type: 'DRONE_COMMAND', droneId: id, action: 'RTH' });
    run(e, 1);
    d = () => e.getSnapshot().drones.find((x) => x.id === id)!;
    expect(d().phase).toBe('RETURN');
    // 정비 입고한 드론은 새 주문을 받지 않는다
    for (const x of e.getSnapshot().drones) e.dispatch({ type: 'DRONE_COMMAND', droneId: x.id, action: 'GROUND' });
    e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-pizza', destBuildingId: 'apt-102' });
    const o2 = e.getSnapshot().orders[1];
    run(e, 20);
    expect(o2.droneId).toBeNull();
    const pizza = e.getSnapshot().drones.find((x) => x.storeId === 'store-pizza')!;
    e.dispatch({ type: 'DRONE_COMMAND', droneId: pizza.id, action: 'UNGROUND' });
    run(e, 5);
    expect(o2.droneId).not.toBeNull();
  }, 60_000);

  it('우선 배송은 대기열 앞으로, 라이더로 넘기면 드론 대신 라이더가 배달한다', () => {
    const e = engine();
    for (const x of e.getSnapshot().drones) e.dispatch({ type: 'DRONE_COMMAND', droneId: x.id, action: 'GROUND' });
    for (let i = 0; i < 3; i++) e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-cafe', destBuildingId: 'apt-101' });
    run(e, 5);
    const [a, b, c] = e.getSnapshot().orders;
    expect(e.dispatch({ type: 'ORDER_COMMAND', orderId: c.id, action: 'PRIORITY' }).ok).toBe(true);
    expect(e.dispatch({ type: 'ORDER_COMMAND', orderId: b.id, action: 'TO_RIDER' }).ok).toBe(true);
    expect(b.mode).toBe('RIDER');
    // 카페 전속 드론 한 대만 정비 끝
    const cafe = e.getSnapshot().drones.find((x) => x.storeId === 'store-cafe')!;
    e.dispatch({ type: 'DRONE_COMMAND', droneId: cafe.id, action: 'UNGROUND' });
    run(e, 3);
    expect(c.droneId).not.toBeNull();
    expect(a.droneId).toBeNull();
    run(e, 900);
    expect(b.status).toBe('DELIVERED');
  }, 60_000);

  it('전체 운항 중지: 새 출발이 없다', () => {
    const e = engine();
    e.dispatch({ type: 'SET_OPS_SUSPEND', on: true });
    e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-cafe', destBuildingId: 'apt-101' });
    run(e, 30);
    expect(e.getSnapshot().orders[0].t.takeoff).toBeUndefined();
    expect(e.getSnapshot().opsSuspended).toBe(true);
    e.dispatch({ type: 'SET_OPS_SUSPEND', on: false });
    run(e, 60);
    expect(e.getSnapshot().orders[0].t.takeoff ?? e.getSnapshot().orders[0].t.assigned).toBeDefined();
  });
});
