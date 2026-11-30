import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../config';
import { LocalSimEngine } from '../engine/LocalSimEngine';
import { defaultMap } from '../map/defaultMap';
import { type DroneContext, classifyBuildingCrash, classifySeparation, incidentReport, summarizeIncidents } from './incidents';

const DT = defaultConfig.time.fixedDtSec;

function ctx(p: Partial<DroneContext> = {}): DroneContext {
  return {
    id: 'D01',
    phase: 'CRUISE',
    role: 'STORE',
    leg: 'CRUISE',
    stage: 'OUTBOUND',
    orderId: null,
    dropoff: null,
    position: { x: 0, y: 0, z: 60 },
    speedMs: 11,
    windMs: 0,
    crossTrackM: 0,
    deviationM: 0,
    predicted: { x: 0, y: 0, z: 60 },
    holdReason: null,
    alert: null,
    battery: 0.8,
    replan: null,
    replanAgoSec: null,
    slipSec: 0,
    balconyLeg: false,
    toLandingM: null,
    ...p,
  };
}

describe('원인 분류 규칙', () => {
  it('건물 충돌: 발코니 접근, 패드 옆 높은 건물, 바람, 코너, 계획 경로', () => {
    expect(classifyBuildingCrash(ctx({ balconyLeg: true, dropoff: '107동 9층' }), '107동', false, null).cause).toBe('BALCONY_WALL');
    expect(classifyBuildingCrash(ctx({ leg: 'DESCEND', windMs: 15 }), 'D동', false, { onThisRoof: false, wallM: 8 }).cause).toBe('PAD_TOO_CLOSE');
    expect(classifyBuildingCrash(ctx({ leg: 'DESCEND' }), '상가 C', false, { onThisRoof: true, wallM: 0 }).cause).toBe('LANDING_DIP');
    expect(classifyBuildingCrash(ctx({ windMs: 7, crossTrackM: 6 }), '101동', false, null).cause).toBe('WIND_DRIFT');
    expect(classifyBuildingCrash(ctx({ crossTrackM: 12 }), '101동', false, null).cause).toBe('CORNER_OVERSHOOT');
    expect(classifyBuildingCrash(ctx(), '101동', true, null).cause).toBe('PATH_THROUGH_BUILDING');
  });

  it('이격 위반: 예약 끔, 돌발 대응, 겹친 재예약, 양보 대기 밀림, 출발 지연, 바람', () => {
    const b = ctx({ id: 'D02', position: { x: 10, y: 0, z: 60 }, predicted: { x: 40, y: 0, z: 60 } });
    expect(classifySeparation(ctx(), b, 10, 15, false).cause).toBe('RESERVATIONS_OFF');
    expect(classifySeparation(ctx({ alert: '재경로: 임시 비행금지구역' }), b, 10, 15, true).cause).toBe('HAZARD_RESPONSE');
    const close = ctx({ id: 'D02', predicted: { x: 10, y: 0, z: 60 }, replan: '대기 끝', replanAgoSec: 2 });
    expect(classifySeparation(ctx(), close, 10, 15, true).cause).toBe('UNCHECKED_REPLAN');
    expect(classifySeparation(ctx(), { ...close, replan: null }, 10, 15, true).cause).toBe('RESERVATION_GAP');
    expect(classifySeparation(ctx(), { ...b, deviationM: 30, holdReason: '대기: 근접 드론 양보' }, 10, 15, true).cause).toBe('HOLD_DRIFT');
    expect(classifySeparation(ctx(), { ...b, deviationM: 30, slipSec: 4 }, 10, 15, true).cause).toBe('SCHEDULE_SLIP');
    expect(classifySeparation(ctx(), { ...b, deviationM: 30, windMs: 6 }, 10, 15, true).cause).toBe('WIND_DRIFT');
  });
});

describe('엔진 사고 기록', () => {
  it('예약을 끄고 피크로 돌리면 이격 위반·공중 충돌이 원인 "예약 꺼짐"으로 기록되고, 보고서가 만들어진다', () => {
    const e = new LocalSimEngine();
    e.load(defaultMap, defaultConfig, 1);
    e.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale: 0 });
    e.dispatch({ type: 'SET_RESERVATIONS', enabled: false });
    e.dispatch({ type: 'SET_PEAK_MODE', ordersPerMin: 6 });
    for (let i = 0; i < 600 / DT; i++) e.step(DT);
    const s = e.getSnapshot();
    expect(s.incidents.length).toBeGreaterThan(0);
    expect(s.incidents.every((i) => i.cause === 'RESERVATIONS_OFF')).toBe(true);
    const sep = s.incidents.find((i) => i.kind === 'SEPARATION')!;
    expect(sep.droneIds).toHaveLength(2);
    expect(sep.drones[0].predicted).not.toBeNull();
    expect(sep.factors.some((f) => f.includes('기준 15m'))).toBe(true);
    // 5m 안이면 공중 충돌로 둘 다 추락 (기록은 한 건)
    const crashes = s.incidents.filter((i) => i.kind === 'CRASH');
    expect(s.safety.crashes).toBe(crashes.length * 2);
    const md = incidentReport(s.incidents, '가상 단지');
    expect(md).toContain('시간-공간 예약이 꺼져 있음');
    expect(summarizeIncidents(s.incidents)[0].cause).toBe('RESERVATIONS_OFF');
  }, 60_000);

  it('지도에 없는 장애물에 부딪히면 장애물 원인으로 기록된다', () => {
    const e = new LocalSimEngine();
    e.load(defaultMap, defaultConfig, 1);
    // 센서를 아주 짧게 해서 피할 수 없게
    e.dispatch({ type: 'SET_HAZARD_SETTINGS', settings: { sensorRangeM: 1 } });
    const r = e.dispatch({ type: 'FLY_MISSION', fromDockId: 'dock-c', toStationId: 'station-s' });
    expect(r.ok).toBe(true);
    const id = (r as { droneId: string }).droneId;
    let injected = false;
    for (let i = 0; i < 600 / DT; i++) {
      e.step(DT);
      const d = e.getSnapshot().drones.find((x) => x.id === id)!;
      if (!injected && d.phase === 'CRUISE' && Math.hypot(d.velocity.x, d.velocity.y) > 8) {
        const h = Math.atan2(d.velocity.x, d.velocity.y);
        e.dispatch({ type: 'INJECT_HAZARD', spec: { kind: 'OBSTACLE', center: { x: d.position.x + Math.sin(h) * 60, y: d.position.y + Math.cos(h) * 60 }, sizeM: 16, heightM: 140 } });
        injected = true;
      }
      if (d.phase === 'FAILED') break;
    }
    const inc = e.getSnapshot().incidents.find((i) => i.kind === 'CRASH');
    expect(inc?.cause).toMatch(/^OBSTACLE_/);
  }, 60_000);
});
