/**
 * 다중 시드 실험: 같은 조건을 시드만 바꿔 여러 번 돌리고, 지표마다 평균 ± 95% 신뢰구간을 낸다.
 * 화면 없이 엔진만 돌리는 순수 모듈이라 Node(CLI)·Web Worker·테스트에서 똑같이 쓴다.
 */
import { SEGMENT_GROUPS, computeDashboard } from '../../store/orderStats';
import type { SimConfig } from '../config';
import { LocalSimEngine } from '../engine/LocalSimEngine';
import type { FleetMode, MapData } from '../types';
import type { WeatherState } from '../wind/weather';
import { replaySteps, type RealWeatherSpec } from '../weather/realWeather';
import { DAEGU_WEATHER } from '../../data/weather';
import { type Diff, type Summary, pairedDiff, summarize } from './stats';

export type OrderLoad =
  /** 일정한 비율로 주문 (포아송 도착) */
  | { kind: 'PEAK'; ordersPerMin: number }
  /** 배달앱 연동: 시간대 수요 곡선을 따른다 */
  | { kind: 'PLATFORM'; peakPerMin: number; startHour: number };

export interface ExperimentCondition {
  id: string;
  label: string;
  load: OrderLoad;
  /** 주문을 받는 시간 (분) */
  orderMin: number;
  /** 주문을 끊은 뒤 남은 주문이 다 끝날 때까지 기다리는 최대 시간 (분). 다 끝나면 일찍 멈춘다 */
  drainMin: number;
  fleetMode?: FleetMode;
  fleetSize?: number;
  balconyShare?: number;
  weather?: Partial<WeatherState>;
  /** 실제 날씨 재생 (대구 ASOS). 시작 시각의 날씨로 시작해 1시간마다 다음 시각 날씨로 바뀐다. weather 보다 우선. */
  realWeather?: RealWeatherSpec;
  /** 조리·포장·운반 시간 배율 (기본 1 = 실제) */
  firstMileScale?: number;
  /** 설정 일부 덮어쓰기 (운영 정책 비교용). 섹션 단위로 합친다 */
  config?: ConfigPatch;
}

export type ConfigPatch = { [K in keyof SimConfig]?: Partial<SimConfig[K]> };

/** 기본 설정에 섹션 단위로 덮어쓴다 (원본은 바꾸지 않는다) */
export function withConfig(base: SimConfig, patch?: ConfigPatch): SimConfig {
  if (!patch) return base;
  const out = { ...base } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) out[k] = { ...(base as unknown as Record<string, object>)[k], ...v };
  return out as unknown as SimConfig;
}

export interface ExperimentSpec {
  id: string;
  title: string;
  /** 무엇을 비교하는지 한 줄 설명 */
  question: string;
  conditions: ExperimentCondition[];
}

/** 한 번 실행의 결과. 시간은 분, 비율은 % */
export interface RunMetrics {
  conditionId: string;
  seed: number;
  created: number;
  delivered: number;
  completionPct: number;
  /** 첫 주문부터 마지막 주문이 끝날 때까지 (상한에 걸리면 그때까지) */
  makespanMin: number;
  riderPct: number;
  /** 라이더 주문이 라이더를 기다린 평균 (분), 라이더 주문 없으면 null */
  riderWaitMin: number | null;
  /** 라이더 배달비 합 (천 원) */
  riderCostK: number;
  avgMin: number | null;
  p90Min: number | null;
  kitchenMin: number | null;
  toPadMin: number | null;
  flightMin: number | null;
  stationWaitMin: number | null;
  lastMileMin: number | null;
  slaPct: number | null;
  crashes: number;
  violations: number;
  nearMisses: number;
  /** 비상착륙 */
  emergencyLandings: number;
  /** 근접 회피로 멈춘 횟수 */
  tacticalHolds: number;
  /** 바람 속 지상 대기로 출발을 미룬 임무 */
  groundHolds: number;
  /** 엔진을 돌린 실제 시간 (ms) */
  wallMs: number;
}

export type MetricKey = Exclude<keyof RunMetrics, 'conditionId' | 'seed' | 'wallMs'>;

export interface MetricDef {
  key: MetricKey;
  label: string;
  unit: string;
  /** 작을수록 좋으면 'low' */
  better: 'low' | 'high';
  digits: number;
}

export const METRICS: MetricDef[] = [
  { key: 'created', label: '주문 수', unit: '건', better: 'high', digits: 1 },
  { key: 'completionPct', label: '완료율', unit: '%', better: 'high', digits: 1 },
  { key: 'makespanMin', label: '전체 처리 시간', unit: '분', better: 'low', digits: 1 },
  { key: 'avgMin', label: '평균 배송 시간', unit: '분', better: 'low', digits: 1 },
  { key: 'p90Min', label: '90% 배송 시간', unit: '분', better: 'low', digits: 1 },
  { key: 'kitchenMin', label: '조리 대기·조리·포장', unit: '분', better: 'low', digits: 1 },
  { key: 'toPadMin', label: '도크·패드까지', unit: '분', better: 'low', digits: 1 },
  { key: 'flightMin', label: '비행', unit: '분', better: 'low', digits: 1 },
  { key: 'stationWaitMin', label: '스테이션 대기', unit: '분', better: 'low', digits: 1 },
  { key: 'lastMileMin', label: '문 앞까지', unit: '분', better: 'low', digits: 1 },
  { key: 'riderPct', label: '라이더로 넘긴 비율', unit: '%', better: 'low', digits: 1 },
  { key: 'riderWaitMin', label: '라이더 기다림', unit: '분', better: 'low', digits: 1 },
  { key: 'riderCostK', label: '라이더 배달비', unit: '천원', better: 'low', digits: 0 },
  { key: 'slaPct', label: '약속 시간 준수율', unit: '%', better: 'high', digits: 1 },
  { key: 'crashes', label: '추락', unit: '회', better: 'low', digits: 1 },
  { key: 'violations', label: '이격 위반', unit: '회', better: 'low', digits: 1 },
  { key: 'nearMisses', label: '근접(NMAC)', unit: '회', better: 'low', digits: 1 },
  { key: 'emergencyLandings', label: '비상착륙', unit: '회', better: 'low', digits: 1 },
  { key: 'tacticalHolds', label: '근접 회피 정지', unit: '회', better: 'low', digits: 0 },
  { key: 'groundHolds', label: '지상 대기 임무', unit: '건', better: 'low', digits: 1 },
];

const groupMin = (segAvg: Partial<Record<string, number>>, label: string): number | null => {
  const g = SEGMENT_GROUPS.find((x) => x.label === label)!;
  const vs = g.keys.map((k) => segAvg[k]);
  if (vs.every((v) => v === undefined)) return null;
  return vs.reduce<number>((a, v) => a + (v ?? 0), 0) / 60;
};

/**
 * 조건 하나를 시드 하나로 끝까지 돌린다.
 * onProgress 는 시뮬레이션 1분마다 진행 비율(0~1, 정리 상한까지 기준 — 일찍 끝나면 1로 건너뛴다)을 알린다.
 */
export function runOnce(map: MapData, config: SimConfig, cond: ExperimentCondition, seed: number, onProgress?: (fraction: number) => void): RunMetrics {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const e = new LocalSimEngine();
  config = withConfig(config, cond.config);
  e.load(map, config, seed);
  // 드론 배치를 바꾸는 명령은 처음부터 다시 시작하므로 먼저 보낸다
  if (cond.fleetMode) e.dispatch({ type: 'SET_FLEET_MODE', mode: cond.fleetMode });
  if (cond.fleetSize !== undefined) e.dispatch({ type: 'SET_FLEET_SIZE', size: cond.fleetSize });
  if (cond.balconyShare !== undefined) e.dispatch({ type: 'SET_BALCONY_SHARE', share: cond.balconyShare });
  if (cond.firstMileScale !== undefined) e.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale: cond.firstMileScale });
  const warm = cond.weather || cond.realWeather ? 5 : 0;
  if (cond.realWeather) {
    const steps = replaySteps(DAEGU_WEATHER, cond.realWeather, Math.ceil((cond.orderMin + cond.drainMin) / 60) + 1);
    if (!steps.length) throw new Error(`실제 날씨 자료 없음: ${cond.realWeather.date} ${cond.realWeather.startHour}시`);
    e.dispatch({ type: 'SET_WEATHER', weather: steps[0].state, rampSec: 0 });
    for (const st of steps.slice(1)) e.dispatch({ type: 'SCHEDULE_WEATHER', at: warm + st.atSec, weather: st.state, label: st.label });
  } else if (cond.weather) e.dispatch({ type: 'SET_WEATHER', weather: cond.weather, rampSec: 0 });

  const dt = config.time.fixedDtSec;
  const planned = (cond.orderMin + cond.drainMin) * 60;
  const reportEvery = Math.round(60 / dt);
  let steps = 0;
  const run = (sec: number) => {
    for (let i = 0, n = Math.round(sec / dt); i < n; i++) {
      e.step(dt);
      if (onProgress && ++steps % reportEvery === 0) onProgress(Math.min(1, (steps * dt) / planned));
    }
  };
  // 바람이 목표값에 닿을 때까지 잠깐 돌린다 (주문은 아직 없음)
  if (warm) run(warm);

  if (cond.load.kind === 'PEAK') e.dispatch({ type: 'SET_PEAK_MODE', ordersPerMin: cond.load.ordersPerMin });
  else e.dispatch({ type: 'SET_PLATFORM_FEED', on: true, peakPerMin: cond.load.peakPerMin, startHour: cond.load.startHour });
  run(cond.orderMin * 60);
  if (cond.load.kind === 'PEAK') e.dispatch({ type: 'SET_PEAK_MODE', ordersPerMin: null });
  else e.dispatch({ type: 'SET_PLATFORM_FEED', on: false });
  const finished = () => e.getSnapshot().orders.every((o) => o.status === 'DELIVERED' || o.status === 'FAILED');
  for (let t = 0; t < cond.drainMin * 60 && !finished(); t += 10) run(10);

  const s = e.getSnapshot();
  const d = computeDashboard(s.orders, s.time);
  const created = s.orders.length;
  const assigned = d.droneAssigned + d.riderAssigned;
  return {
    conditionId: cond.id,
    seed,
    created,
    delivered: d.delivered,
    completionPct: created ? (d.delivered / created) * 100 : 0,
    makespanMin: (s.time - warm) / 60,
    riderPct: assigned ? (d.riderAssigned / assigned) * 100 : 0,
    riderWaitMin: s.riders.orders - s.riders.queued > 0 ? s.riders.waitSecSum / (s.riders.orders - s.riders.queued) / 60 : null,
    riderCostK: s.riders.costWon / 1000,
    avgMin: d.avgTotalSec === null ? null : d.avgTotalSec / 60,
    p90Min: d.p90Sec === null ? null : d.p90Sec / 60,
    kitchenMin: groupMin(d.segAvg, '조리 대기·조리·포장'),
    toPadMin: groupMin(d.segAvg, '도크·패드까지'),
    flightMin: groupMin(d.segAvg, '비행'),
    stationWaitMin: groupMin(d.segAvg, '스테이션 대기'),
    lastMileMin: groupMin(d.segAvg, '문 앞까지'),
    slaPct: d.sla.done ? (d.sla.onTime / d.sla.done) * 100 : null,
    crashes: s.safety.crashes,
    violations: s.traffic.violationEvents,
    nearMisses: s.safety.nearMisses,
    emergencyLandings: s.safety.emergencyLandings,
    tacticalHolds: s.traffic.tacticalHolds,
    groundHolds: s.traffic.groundHolds,
    wallMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
  };
}

/** 시드 목록: base, base+1, ... (같은 시드 목록을 모든 조건에 써서 공정하게 비교한다) */
export const seedList = (count: number, base = 1): number[] => Array.from({ length: count }, (_, i) => base + i);

/** 실행할 (조건, 시드) 목록. 진행률을 고르게 보이도록 시드 단위로 섞어 돈다 */
export function plannedRuns(spec: ExperimentSpec, seeds: readonly number[]): { cond: ExperimentCondition; seed: number }[] {
  return seeds.flatMap((seed) => spec.conditions.map((cond) => ({ cond, seed })));
}

export interface ConditionSummary {
  conditionId: string;
  label: string;
  runs: number;
  metrics: Partial<Record<MetricKey, Summary>>;
}

export function summarizeRuns(spec: ExperimentSpec, runs: readonly RunMetrics[]): ConditionSummary[] {
  return spec.conditions.map((c) => {
    const rs = runs.filter((r) => r.conditionId === c.id);
    const metrics: Partial<Record<MetricKey, Summary>> = {};
    for (const m of METRICS) {
      const s = summarize(rs.map((r) => r[m.key]));
      if (s) metrics[m.key] = s;
    }
    return { conditionId: c.id, label: c.label, runs: rs.length, metrics };
  });
}

/**
 * 기준 조건(첫 번째) 대비 각 조건의 차이. 같은 시드끼리 짝지어 비교한다 (공통 난수).
 * 돌려준 배열은 summaries 와 같은 순서이고, 기준 자리는 빈 객체다.
 */
export function diffsVsBaseline(spec: ExperimentSpec, runs: readonly RunMetrics[]): Partial<Record<MetricKey, Diff | null>>[] {
  const base = spec.conditions[0];
  const seeds = [...new Set(runs.map((r) => r.seed))].sort((a, b) => a - b);
  const bySeed = (condId: string) => {
    const m = new Map(runs.filter((r) => r.conditionId === condId).map((r) => [r.seed, r]));
    return seeds.map((s) => m.get(s));
  };
  const a = base ? bySeed(base.id) : [];
  return spec.conditions.map((c, i) => {
    const out: Partial<Record<MetricKey, Diff | null>> = {};
    if (i === 0) return out;
    const b = bySeed(c.id);
    for (const m of METRICS) out[m.key] = pairedDiff(a.map((r) => r?.[m.key]), b.map((r) => r?.[m.key]));
    return out;
  });
}

/** 전체 실행: 끝날 때마다 onRun 으로 알린다 */
export function runExperiment(
  map: MapData,
  config: SimConfig,
  spec: ExperimentSpec,
  seeds: readonly number[],
  onRun?: (r: RunMetrics, done: number, total: number) => void,
): RunMetrics[] {
  const plan = plannedRuns(spec, seeds);
  const out: RunMetrics[] = [];
  for (const { cond, seed } of plan) {
    const r = runOnce(map, config, cond, seed);
    out.push(r);
    onRun?.(r, out.length, plan.length);
  }
  return out;
}

// ── 표시·내보내기 ──

export function fmtSummary(s: Summary | undefined, digits = 1): string {
  if (!s) return '-';
  const m = s.mean.toFixed(digits);
  return Number.isNaN(s.ci95) ? m : `${m} ± ${s.ci95.toFixed(digits)}`;
}

function csvCell(v: string | number | null | undefined): string {
  if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) return '';
  const s = typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(3)) : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 실행별 한 줄 (엑셀에서 한글이 깨지지 않게 BOM) */
export function runsToCsv(spec: ExperimentSpec, runs: readonly RunMetrics[]): string {
  const label = (id: string) => spec.conditions.find((c) => c.id === id)?.label ?? id;
  const header = ['조건', '시드', ...METRICS.map((m) => `${m.label}(${m.unit})`), '실행 시간(ms)'];
  const rows = runs.map((r) => [label(r.conditionId), r.seed, ...METRICS.map((m) => r[m.key]), Math.round(r.wallMs)].map(csvCell).join(','));
  return '﻿' + [header.map(csvCell).join(','), ...rows].join('\r\n') + '\r\n';
}

/** 조건 × 지표 요약 (평균, 95% 신뢰구간 반폭, 표준편차, 최소, 최대) */
export function summaryToCsv(summaries: readonly ConditionSummary[]): string {
  const header = ['조건', '시드 수', '지표', '단위', '평균', '95% CI ±', '표준편차', '최소', '최대'];
  const rows: string[] = [];
  for (const s of summaries) {
    for (const m of METRICS) {
      const v = s.metrics[m.key];
      if (!v) continue;
      rows.push([s.label, s.runs, m.label, m.unit, v.mean, v.ci95, v.sd, v.min, v.max].map(csvCell).join(','));
    }
  }
  return '﻿' + [header.map(csvCell).join(','), ...rows].join('\r\n') + '\r\n';
}

/** README 에 붙일 마크다운 표 */
export function summaryToMarkdown(spec: ExperimentSpec, runs: readonly RunMetrics[], metricKeys?: readonly MetricKey[]): string {
  const summaries = summarizeRuns(spec, runs);
  const ms = METRICS.filter((m) => !metricKeys || metricKeys.includes(m.key)).filter((m) => summaries.some((s) => s.metrics[m.key]));
  const diffs = diffsVsBaseline(spec, runs);
  const head = `| 조건 | ${ms.map((m) => `${m.label}(${m.unit})`).join(' | ')} |`;
  const sep = `|---|${ms.map(() => '---').join('|')}|`;
  const rows = summaries.map((s, i) => {
    const cells = ms.map((m) => {
      const d = diffs[i][m.key];
      return fmtSummary(s.metrics[m.key], m.digits) + (d?.significant ? ' *' : '');
    });
    return `| ${s.label} | ${cells.join(' | ')} |`;
  });
  const n = summaries[0]?.runs ?? 0;
  return [`**${spec.title}** — 시드 ${n}개, 평균 ± 95% 신뢰구간. \\* = 첫 줄(기준)과 같은 시드끼리 비교해 95% 수준에서 차이 있음`, '', head, sep, ...rows].join('\n');
}
