/** M14 라이더 인원: 수가 정해지면 줄을 서고, 가장 가까운 빈 라이더가 가게 → 집을 돈다 */
import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../config';
import { withConfig } from '../experiments/runExperiment';
import { defaultMap } from '../map/defaultMap';
import { LocalSimEngine } from './LocalSimEngine';

const DT = defaultConfig.time.fixedDtSec;

/** 전체 운항 중지 상태에서 주문 n건을 넣어 모두 라이더로 보낸다 */
function riderRun(count: number | null, n: number, sec: number) {
  const e = new LocalSimEngine();
  e.load(defaultMap, withConfig(defaultConfig, { rider: { count } }), 1);
  e.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale: 0 });
  e.dispatch({ type: 'SET_OPS_SUSPEND', on: true });
  for (let i = 0; i < n; i++) e.dispatch({ type: 'CREATE_ORDER' });
  for (let i = 0; i < Math.round(sec / DT); i++) e.step(DT);
  return e.getSnapshot();
}
const riderTimes = (s: ReturnType<typeof riderRun>) =>
  s.orders.filter((o) => o.mode === 'RIDER' && o.t.delivered !== undefined).map((o) => o.t.delivered! - o.t.riderQueued!);

describe('라이더 인원', () => {
  it('기본 4명, 배달비가 쌓인다', () => {
    expect(defaultConfig.rider.count).toBe(4);
    const s = riderRun(4, 3, 3600);
    expect(s.riders.total).toBe(4);
    expect(s.riders.orders).toBe(3);
    expect(s.riders.costWon).toBeGreaterThanOrEqual(3 * defaultConfig.rider.feeBaseWon);
    expect(s.orders.every((o) => o.status === 'DELIVERED')).toBe(true);
    expect(s.orders.every((o) => o.t.riderPickup !== undefined && o.t.riderPickup <= o.t.delivered!)).toBe(true);
  }, 60_000);

  it('1명이면 줄을 서서 차례로 배송한다 (무제한보다 오래 걸림)', () => {
    const one = riderRun(1, 6, 4 * 3600);
    expect(one.riders.maxQueued).toBeGreaterThanOrEqual(4);
    expect(one.riders.waitSecSum).toBeGreaterThan(0);
    expect(one.orders.every((o) => o.status === 'DELIVERED')).toBe(true);
    // 한 명이 돌므로 배정 시각이 겹치지 않는다
    const jobs = one.orders.map((o) => [o.t.assigned!, o.t.delivered!] as const).sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < jobs.length; i++) expect(jobs[i][0]).toBeGreaterThanOrEqual(jobs[i - 1][1] - 1e-6);

    const inf = riderRun(null, 6, 4 * 3600);
    expect(inf.riders.total).toBeNull();
    expect(inf.riders.waitSecSum).toBe(0);
    const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(avg(riderTimes(one))).toBeGreaterThan(avg(riderTimes(inf)) * 1.5);
  }, 60_000);

  it('0명이면 아무도 배송하지 못하고 줄에 남는다', () => {
    const s = riderRun(0, 2, 1800);
    expect(s.riders.queued).toBe(2);
    expect(s.orders.some((o) => o.status === 'DELIVERED')).toBe(false);
  }, 60_000);
});
