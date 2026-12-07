import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../config';
import { defaultMap } from '../map/defaultMap';
import { EXPERIMENTS } from './presets';
import {
  type ExperimentSpec,
  type RunMetrics,
  diffsVsBaseline,
  runExperiment,
  runOnce,
  runsToCsv,
  seedList,
  summarizeRuns,
  summaryToMarkdown,
} from './runExperiment';
import { pairedDiff, summarize, t95, welchDiff } from './stats';

describe('기초 통계', () => {
  it('t 임계값: 자유도가 작으면 크고, 커지면 1.96 에 가까워진다', () => {
    expect(t95(1)).toBeCloseTo(12.706);
    expect(t95(4)).toBeCloseTo(2.776);
    expect(t95(29)).toBeCloseTo(2.045);
    expect(t95(1000)).toBeCloseTo(1.96);
    expect(t95(4.7)).toBe(t95(4)); // 소수 자유도는 내림 (보수적)
  });

  it('평균·표준편차·95% 신뢰구간', () => {
    const s = summarize([2, 4, 4, 4, 5, 5, 7, 9])!;
    expect(s.n).toBe(8);
    expect(s.mean).toBe(5);
    expect(s.sd).toBeCloseTo(2.138, 3);
    expect(s.ci95).toBeCloseTo((2.365 * 2.138) / Math.sqrt(8), 2);
    expect(s.min).toBe(2);
    expect(s.max).toBe(9);
  });

  it('값이 없거나 하나면: null 은 빼고, 하나면 신뢰구간 없음', () => {
    expect(summarize([])).toBeNull();
    expect(summarize([null, undefined, NaN])).toBeNull();
    const one = summarize([3, null])!;
    expect(one.n).toBe(1);
    expect(Number.isNaN(one.ci95)).toBe(true);
  });

  it('짝지은 비교는 시드 사이 변동을 빼서, Welch 로는 못 찾는 일정한 차이를 찾는다', () => {
    // 시드마다 크게 다르지만 b 는 늘 a 보다 1 작다
    const a = [10, 20, 30, 40, 50];
    const b = [9.2, 18.9, 29.1, 38.8, 49.0];
    expect(welchDiff(summarize(a), summarize(b))!.significant).toBe(false);
    const p = pairedDiff(a, b)!;
    expect(p.diff).toBeCloseTo(-1, 1);
    expect(p.significant).toBe(true);
    // 차이가 0 주변에서 오락가락하면 차이 없음
    expect(pairedDiff([1, 2, 3, 4], [1.5, 1.6, 3.4, 3.7])!.significant).toBe(false);
    // 한쪽 값이 없는 시드는 뺀다
    expect(pairedDiff([1, null, 3], [2, 5, 4])!.df).toBe(1);
  });
});

/** 짧고 빠른 실험: 주방을 즉시 처리하고 주문 4분만 받는다 */
const quick: ExperimentSpec = {
  id: 'quick',
  title: '빠른 확인',
  question: '테스트용',
  conditions: [
    { id: 'hub', label: 'HUB', fleetMode: 'HUB', load: { kind: 'PEAK', ordersPerMin: 2 }, orderMin: 4, drainMin: 30, firstMileScale: 0 },
    { id: 'shared', label: '스루+공유', fleetMode: 'THRU_SHARED', load: { kind: 'PEAK', ordersPerMin: 2 }, orderMin: 4, drainMin: 30, firstMileScale: 0 },
  ],
};

describe('다중 시드 실행', () => {
  it('같은 시드는 결과가 똑같고, 시드가 다르면 주문 패턴이 달라진다', () => {
    const c = quick.conditions[0];
    const strip = (r: RunMetrics) => ({ ...r, wallMs: 0 });
    const a = runOnce(defaultMap, defaultConfig, c, 1);
    expect(strip(runOnce(defaultMap, defaultConfig, c, 1))).toEqual(strip(a));
    const others = [2, 3, 4].map((s) => runOnce(defaultMap, defaultConfig, c, s));
    expect(others.some((r) => r.created !== a.created || r.avgMin !== a.avgMin)).toBe(true);
  }, 120_000);

  it('남은 주문이 다 끝나면 상한 전에 멈추고, 지표가 채워진다', () => {
    const r = runOnce(defaultMap, defaultConfig, quick.conditions[1], 1);
    expect(r.created).toBeGreaterThan(0);
    expect(r.completionPct).toBe(100);
    expect(r.makespanMin).toBeLessThan(4 + 30);
    expect(r.avgMin).toBeGreaterThan(0);
    expect(r.flightMin).toBeGreaterThan(0);
    expect(r.crashes).toBe(0);
    expect(r.slaPct).toBeNull(); // 배달앱 주문이 아니면 약속 시간이 없다
  }, 120_000);

  it('모든 조건이 같은 시드 목록으로 돌고, 요약·비교·CSV·표가 나온다', () => {
    const seen: number[] = [];
    const runs = runExperiment(defaultMap, defaultConfig, quick, seedList(3), (_r, done, total) => {
      seen.push(done);
      expect(total).toBe(6);
    });
    expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
    for (const c of quick.conditions) expect(runs.filter((r) => r.conditionId === c.id).map((r) => r.seed)).toEqual([1, 2, 3]);
    // 공통 난수: 같은 시드면 조건이 달라도 들어온 주문 수가 같다
    for (const s of [1, 2, 3]) {
      const [h, t] = quick.conditions.map((c) => runs.find((r) => r.seed === s && r.conditionId === c.id)!);
      expect(h.created).toBe(t.created);
    }
    const sum = summarizeRuns(quick, runs);
    expect(sum.map((s) => s.runs)).toEqual([3, 3]);
    expect(sum[0].metrics.avgMin!.n).toBe(3);
    const d = diffsVsBaseline(quick, runs);
    expect(d[0]).toEqual({});
    expect(d[1].created!.diff).toBe(0);
    const csv = runsToCsv(quick, runs);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.trim().split('\r\n')).toHaveLength(7);
    const md = summaryToMarkdown(quick, runs, ['avgMin', 'flightMin']);
    expect(md).toContain('| HUB |');
    expect(md).toContain('평균 배송 시간(분)');
  }, 300_000);

  it('미리 정한 실험: 조건 id 가 겹치지 않고, 같은 실험 안에서는 주문 부하가 같다', () => {
    for (const e of EXPERIMENTS) {
      expect(new Set(e.conditions.map((c) => c.id)).size).toBe(e.conditions.length);
      expect(new Set(e.conditions.map((c) => JSON.stringify([c.load, c.orderMin]))).size).toBe(1);
    }
  });
});
