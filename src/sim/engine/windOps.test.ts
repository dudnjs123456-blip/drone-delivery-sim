/** M11 바람 대응 운영: 경로별 기체 한계, 낮은 고도, 지상 대기 */
import { describe, expect, it } from 'vitest';
import { type SimConfig, defaultConfig } from '../config';
import { withConfig } from '../experiments/runExperiment';
import { defaultMap } from '../map/defaultMap';
import { LocalSimEngine } from './LocalSimEngine';

const DT = defaultConfig.time.fixedDtSec;
const run = (e: LocalSimEngine, sec: number, until?: () => boolean) => {
  for (let i = 0; i < Math.round(sec / DT); i++) {
    e.step(DT);
    if (until?.()) return;
  }
};
function engine(cfg: SimConfig, windMs: number) {
  const e = new LocalSimEngine();
  e.load(defaultMap, cfg, 1);
  e.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale: 0 });
  e.dispatch({ type: 'SET_WEATHER', weather: { windMeanMs: windMs, gustiness: 0.3, windFromDeg: 270 }, rampSec: 0 });
  run(e, 5);
  return e;
}
const envelope = (ratio: number | null, ground = 0) => withConfig(defaultConfig, { wind: { envelopeGustRatio: ratio }, traffic: { groundHoldMaxSec: ground } });

describe('경로별 기체 한계', () => {
  it('기본값: 기체 한계 85% 켬, 지상 대기 끔 (실험에서 효과 없음)', () => {
    expect(defaultConfig.wind.envelopeGustRatio).toBe(0.85);
    expect(defaultConfig.traffic.groundHoldMaxSec).toBe(0);
  });

  it('지상 10m 바람은 운항 기준 안이어도, 순항 고도 돌풍이 한계를 넘으면 띄우지 않고 기다리다 라이더로 넘긴다', () => {
    const e = engine(envelope(0.7), 8);
    expect(e.getSnapshot().weather.status.level).not.toBe('SUSPENDED'); // 지상 기준으로는 운항 가능
    const r = e.dispatch({ type: 'CREATE_ORDER' });
    const id = (r as { orderId: string }).orderId;
    const o = () => e.getSnapshot().orders.find((x) => x.id === id)!;
    run(e, 60);
    expect(o().t.takeoff).toBeUndefined();
    expect(o().mode).toBe('DRONE');
    run(e, defaultConfig.rider.fallbackAfterSec + 10);
    expect(o().mode).toBe('RIDER');
    expect(e.getSnapshot().drones.every((d) => d.phase === 'IDLE')).toBe(true);
  }, 60_000);

  it('약한 바람에서는 한계를 켜도 그대로 드론이 배송한다', () => {
    const e = engine(envelope(0.7), 2);
    const r = e.dispatch({ type: 'CREATE_ORDER' });
    const id = (r as { orderId: string }).orderId;
    const o = () => e.getSnapshot().orders.find((x) => x.id === id)!;
    run(e, 1200, () => o().status === 'DELIVERED');
    expect(o().status).toBe('DELIVERED');
    expect(o().mode).toBe('DRONE');
  }, 60_000);

  it('중간 바람에서는 높은 고도 대신 낮은 고도 쌍으로 날아 한계를 지킨다', () => {
    const e = engine(envelope(0.85), 6);
    const r = e.dispatch({ type: 'CREATE_ORDER', storeId: 'store-chicken' });
    const id = (r as { orderId: string }).orderId;
    const o = () => e.getSnapshot().orders.find((x) => x.id === id)!;
    let maxZ = 0;
    run(e, 1200, () => {
      const d = e.getSnapshot().drones.find((x) => x.id === o().droneId);
      if (d) maxZ = Math.max(maxZ, d.position.z);
      return o().status === 'DELIVERED' || o().mode === 'RIDER';
    });
    expect(o().mode).toBe('DRONE');
    expect(o().status).toBe('DELIVERED');
    // 기본 쌍(60/90, 120/90)이 아니라 낮은 쌍(30/60 등)으로
    expect(maxZ).toBeLessThan(85);
  }, 60_000);
});
