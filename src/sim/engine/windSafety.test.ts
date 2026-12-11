/** M15 바람 속 남은 사고: 바람 예비 배터리, 동시 임무 제한, 옆 건물 여유 */
import { describe, expect, it } from 'vitest';
import { type SimConfig, defaultConfig } from '../config';
import { withConfig } from '../experiments/runExperiment';
import { prepareMap } from '../map/defaultMap';
import rawVirtual from '../../data/map.json';
import { LocalSimEngine } from './LocalSimEngine';

const map = prepareMap(rawVirtual);
const DT = defaultConfig.time.fixedDtSec;

function start(cfg: SimConfig, windMs: number, perMin: number) {
  const e = new LocalSimEngine();
  e.load(map, cfg, 2);
  e.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale: 0 });
  e.dispatch({ type: 'SET_WEATHER', weather: { windMeanMs: windMs, gustiness: 0.3, windFromDeg: 270 }, rampSec: 0 });
  for (let i = 0; i < 5 / DT; i++) e.step(DT);
  e.dispatch({ type: 'SET_PEAK_MODE', ordersPerMin: perMin });
  return e;
}

describe('바람 속 사고 줄이기 (M15)', () => {
  it('기본값: 동시 임무 8대 (4m/s 이상), 바람 예비·옆 건물 여유는 효과가 없어 끔', () => {
    expect(defaultConfig.traffic.windFlightCap).toBe(8);
    expect(defaultConfig.traffic.windFlightCapFromMs).toBe(4);
    expect(defaultConfig.drone.windReservePerMs).toBe(0);
    expect(defaultConfig.traffic.windSideClearancePerMs).toBeNull();
  });

  it('바람 예비 배터리: 너무 크게 잡으면 바람 속에서는 아무도 뜨지 않는다 (무풍은 그대로)', () => {
    const cfg = withConfig(defaultConfig, { drone: { windReservePerMs: 0.2 } });
    const windy = start(cfg, 4, 4);
    for (let i = 0; i < 240 / DT; i++) windy.step(DT);
    expect(windy.getSnapshot().orders.filter((o) => o.mode === 'DRONE' && o.t.takeoff !== undefined).length).toBe(0);
    const calm = start(cfg, 0, 4);
    for (let i = 0; i < 240 / DT; i++) calm.step(DT);
    expect(calm.getSnapshot().orders.filter((o) => o.t.takeoff !== undefined).length).toBeGreaterThan(0);
  }, 120_000);

  it('동시 임무 제한: 바람이 기준 이상이면 주문을 실은 드론이 상한을 넘지 않는다', () => {
    const cfg = withConfig(defaultConfig, { traffic: { windFlightCap: 2, windSideClearancePerMs: null } });
    const e = start(cfg, 4.5, 10);
    let max = 0;
    for (let i = 0; i < 400 / DT; i++) {
      e.step(DT);
      if (i % 20 === 0) max = Math.max(max, e.getSnapshot().drones.filter((d) => d.orderId !== null).length);
    }
    expect(max).toBeGreaterThan(0);
    expect(max).toBeLessThanOrEqual(2);
  }, 120_000);

  it('옆 건물 여유: 터무니없이 크게 잡으면 모든 경로가 바람 기준에 걸려 라이더로 간다', () => {
    const cfg = withConfig(defaultConfig, { traffic: { windSideClearancePerMs: 100 } });
    const e = start(cfg, 3, 4);
    for (let i = 0; i < 400 / DT; i++) e.step(DT);
    const s = e.getSnapshot();
    expect(s.orders.filter((o) => o.t.takeoff !== undefined).length).toBe(0);
    expect(s.orders.some((o) => o.mode === 'RIDER')).toBe(true);
  }, 120_000);
});
