/**
 * 다중 시드 실험용 기초 통계. 외부 라이브러리 없이 평균·표준편차·95% 신뢰구간·두 조건 차이(Welch)를 낸다.
 * 시드 수가 적으므로(3~30) 정규분포 1.96 대신 t 분포 임계값을 쓴다.
 */

/** 양측 95% t 임계값, 자유도 1~30 */
const T95 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08,
  2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
];

/** 자유도 df 의 양측 95% t 임계값 (소수 자유도는 내림해 보수적으로) */
export function t95(df: number): number {
  if (!(df >= 1)) return NaN;
  const i = Math.floor(df);
  if (i <= 30) return T95[i - 1];
  if (i <= 40) return 2.021;
  if (i <= 60) return 2.0;
  if (i <= 120) return 1.98;
  return 1.96;
}

export interface Summary {
  n: number;
  mean: number;
  /** 표본 표준편차 (n-1) */
  sd: number;
  /** 평균의 95% 신뢰구간 반폭 (n < 2 면 NaN) */
  ci95: number;
  min: number;
  max: number;
}

/** null·NaN 은 빼고 요약한다. 값이 하나도 없으면 null */
export function summarize(values: readonly (number | null | undefined)[]): Summary | null {
  const v = values.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  const n = v.length;
  if (!n) return null;
  const mean = v.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
  const ci95 = n > 1 ? (t95(n - 1) * sd) / Math.sqrt(n) : NaN;
  return { n, mean, sd, ci95, min: Math.min(...v), max: Math.max(...v) };
}

export interface Diff {
  /** b - a */
  diff: number;
  /** 차이의 95% 신뢰구간 반폭 (Welch) */
  ci95: number;
  /** Welch–Satterthwaite 자유도 */
  df: number;
  /** 신뢰구간이 0을 포함하지 않으면 true (95% 수준에서 차이가 있다) */
  significant: boolean;
}

/** 두 조건 평균 차이 (b - a). 각 조건 표본이 2개 이상이어야 한다 */
export function welchDiff(a: Summary | null, b: Summary | null): Diff | null {
  if (!a || !b || a.n < 2 || b.n < 2) return null;
  const va = (a.sd * a.sd) / a.n;
  const vb = (b.sd * b.sd) / b.n;
  const diff = b.mean - a.mean;
  const se = Math.sqrt(va + vb);
  if (se === 0) return { diff, ci95: 0, df: a.n + b.n - 2, significant: diff !== 0 };
  const df = (va + vb) ** 2 / (va ** 2 / (a.n - 1) + vb ** 2 / (b.n - 1));
  const ci95 = t95(df) * se;
  return { diff, ci95, df, significant: Math.abs(diff) > ci95 };
}

/**
 * 짝지은 차이 (b - a): 같은 시드끼리 차이를 구해 그 평균의 신뢰구간을 낸다.
 * 모든 조건이 같은 시드(같은 주문 패턴)로 돌므로, 시드 사이 변동이 빠져 Welch 보다 훨씬 예민하다.
 * 둘 중 하나라도 값이 없는 시드는 뺀다.
 */
export function pairedDiff(a: readonly (number | null | undefined)[], b: readonly (number | null | undefined)[]): Diff | null {
  const d: number[] = [];
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i];
    const y = b[i];
    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) d.push(y - x);
  }
  const s = summarize(d);
  if (!s || s.n < 2) return null;
  if (s.sd === 0) return { diff: s.mean, ci95: 0, df: s.n - 1, significant: s.mean !== 0 };
  return { diff: s.mean, ci95: s.ci95, df: s.n - 1, significant: Math.abs(s.mean) > s.ci95 };
}
