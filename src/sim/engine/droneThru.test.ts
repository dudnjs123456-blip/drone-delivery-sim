import { describe, expect, it } from 'vitest';
import { type SimConfig, defaultConfig } from '../config';
import { defaultMap } from '../map/defaultMap';
import { activeDocks, dockLaunchPads, dockParking } from '../map/pads';
import type { FleetMode } from '../types';
import { LocalSimEngine } from './LocalSimEngine';

const DT = defaultConfig.time.fixedDtSec;

function cfg(mode: FleetMode, patch: Partial<SimConfig['fleet']> = {}): SimConfig {
  return { ...defaultConfig, fleet: { ...defaultConfig.fleet, mode, ...patch } };
}

/** 가게 공정은 즉시 처리해 드론 배치·지원만 본다 */
function engine(c: SimConfig, seed = 1) {
  const e = new LocalSimEngine();
  e.load(defaultMap, c, seed);
  e.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale: 0 });
  return e;
}
const run = (e: LocalSimEngine, sec: number, each?: () => boolean | void) => {
  for (let i = 0; i < Math.round(sec / DT); i++) {
    e.step(DT);
    if (each?.()) return;
  }
};

describe('드론 스루 배치', () => {
  it('가게마다 전속 드론을 가게 패드 격납고에, 공유 드론은 공용 도크에 둔다', () => {
    const e = engine(cfg('THRU_SHARED'));
    const ds = e.getSnapshot().drones;
    const f = defaultConfig.fleet;
    for (const st of defaultMap.stores) {
      const mine = ds.filter((d) => d.role === 'STORE' && d.storeId === st.id);
      expect(mine).toHaveLength(f.perStore[st.id]);
      expect(mine.every((d) => d.homeDockId === st.thruDockId && d.baseDockId === st.thruDockId)).toBe(true);
    }
    const shared = ds.filter((d) => d.role === 'SHARED');
    expect(shared).toHaveLength(f.sharedCount);
    expect(new Set(shared.map((d) => d.homeDockId))).toEqual(new Set(['dock-a', 'dock-c']));
    // 모두 서로 다른 격납고 칸에
    const keys = ds.map((d) => `${d.position.x},${d.position.y},${d.position.z}`);
    expect(new Set(keys).size).toBe(ds.length);
    for (const d of ds) {
      const dock = defaultMap.docks.find((x) => x.id === d.homeDockId)!;
      expect(dockParking(defaultMap, dock)).toContainEqual(d.position);
    }
  });

  it('전속만(THRU)은 공유 드론이 없고, HUB 는 가게 패드를 쓰지 않는다', () => {
    const thru = engine(cfg('THRU')).getSnapshot();
    expect(thru.drones.every((d) => d.role === 'STORE')).toBe(true);
    expect(thru.fleetMode).toBe('THRU');
    const hub = engine(cfg('HUB')).getSnapshot();
    expect(hub.drones).toHaveLength(defaultConfig.fleet.droneCount);
    expect(hub.drones.every((d) => d.role === 'HUB' && !d.homeDockId.startsWith('thru-'))).toBe(true);
    expect(activeDocks(defaultMap, 'HUB').some((d) => d.kind === 'THRU')).toBe(false);
  });

  it('같은 옥상의 패드는 서로 30m(최소 이격 2배) 이상 떨어져 있다', () => {
    const pads = activeDocks(defaultMap, 'THRU_SHARED').flatMap((d) => dockLaunchPads(defaultMap, d, 'THRU_SHARED').map((p) => ({ p, b: d.buildingId })));
    for (let i = 0; i < pads.length; i++) {
      for (let j = i + 1; j < pads.length; j++) {
        if (pads[i].b !== pads[j].b) continue;
        expect(Math.hypot(pads[i].p.x - pads[j].p.x, pads[i].p.y - pads[j].p.y)).toBeGreaterThanOrEqual(defaultConfig.traffic.minSeparationM * 2);
      }
    }
  });

  it('운영 방식을 바꾸면 처음부터 다시 시작한다', () => {
    const e = engine(cfg('THRU_SHARED'));
    e.dispatch({ type: 'CREATE_ORDER' });
    run(e, 5);
    expect(e.dispatch({ type: 'SET_FLEET_MODE', mode: 'HUB' }).ok).toBe(true);
    const s = e.getSnapshot();
    expect(s.time).toBe(0);
    expect(s.orders).toHaveLength(0);
    expect(s.fleetMode).toBe('HUB');
    // 초기화해도 방식은 유지
    e.reset();
    expect(e.getSnapshot().fleetMode).toBe('HUB');
  });
});

describe('가게 전속 + 공유 지원', () => {
  it('전속 드론은 배송 후 자기 가게 패드로 돌아오고, 한가하면 공유 드론을 부르지 않는다', () => {
    const e = engine(cfg('THRU_SHARED'));
    const start = new Map(e.getSnapshot().drones.map((x) => [x.id, { ...x.position }]));
    e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-pizza', destBuildingId: 'apt-101' });
    const o = e.getSnapshot().orders[0];
    run(e, 2);
    const d = e.getSnapshot().drones.find((x) => x.id === o.droneId)!;
    expect(d.role).toBe('STORE');
    const home = start.get(d.id)!;
    run(e, 600, () => d.phase === 'IDLE' && o.t.landed !== undefined && !d.taxi);
    run(e, 10);
    expect(o.t.landed).toBeDefined();
    expect(d.homeDockId).toBe('thru-pizza');
    expect(d.position).toEqual(home);
    expect(o.sharedDrone).toBeUndefined();
    expect(e.getSnapshot().fleet.loansStarted).toBe(0);
  });

  it('가게 드론이 모두 나가 있으면 가까운 공유 드론이 와서 배송하고, 한가해지면 소속 도크로 돌아간다', () => {
    const e = engine(cfg('THRU_SHARED'));
    const n = 8;
    for (let i = 0; i < n; i++) e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-cafe' });
    const os = e.getSnapshot().orders;
    let maxAtCafe = 0;
    run(e, 900, () => {
      const at = e.getSnapshot().drones.filter((d) => d.homeDockId === 'thru-cafe').length;
      maxAtCafe = Math.max(maxAtCafe, at);
      return os.every((o) => o.t.landed !== undefined);
    });
    const s = e.getSnapshot();
    expect(os.every((o) => o.t.landed !== undefined)).toBe(true);
    expect(s.fleet.loansDone).toBeGreaterThan(0);
    expect(os.filter((o) => o.sharedDrone).length).toBe(s.fleet.sharedOrders);
    expect(s.fleet.sharedOrders).toBeGreaterThan(0);
    // 격납고 칸을 넘지 않는다
    expect(maxAtCafe).toBeLessThanOrEqual(dockParking(defaultMap, defaultMap.docks.find((d) => d.id === 'thru-cafe')!).length);
    // 카페는 공용 도크 C 와 같은 옥상이라 그쪽 공유 드론이 먼저 온다
    const firstLoan = s.hazardLog.find((l) => l.text.includes('지원 ('));
    expect(firstLoan?.text).toContain('도크 C');
    // 할 일이 끝나면 모두 소속 도크로
    run(e, defaultConfig.fleet.loanReturnIdleSec + 400);
    const after = e.getSnapshot();
    expect(after.fleet.returnsDone).toBe(after.fleet.loansDone);
    expect(after.drones.filter((d) => d.role === 'SHARED').every((d) => d.homeDockId === d.baseDockId && d.phase === 'IDLE')).toBe(true);
    // 전속 드론은 끝까지 가게 소속
    expect(after.drones.filter((d) => d.role === 'STORE').every((d) => d.homeDockId === d.baseDockId)).toBe(true);
    expect(after.traffic.violationEvents).toBe(0);
  }, 30_000);

  it('전속만(THRU)은 몰려도 지원이 없어 더 오래 기다린다', () => {
    const wait = (mode: FleetMode) => {
      const e = engine(cfg(mode));
      for (let i = 0; i < 8; i++) e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-cafe' });
      const os = e.getSnapshot().orders;
      run(e, 1500, () => os.every((o) => o.t.takeoff !== undefined));
      expect(os.every((o) => o.t.takeoff !== undefined)).toBe(true);
      const s = e.getSnapshot();
      return { lastTakeoff: Math.max(...os.map((o) => o.t.takeoff!)), loans: s.fleet.loansStarted };
    };
    const only = wait('THRU');
    const shared = wait('THRU_SHARED');
    expect(only.loans).toBe(0);
    expect(shared.loans).toBeGreaterThan(0);
    expect(shared.lastTakeoff).toBeLessThan(only.lastTakeoff);
  }, 30_000);
});
