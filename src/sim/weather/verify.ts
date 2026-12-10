/**
 * 예보 검증 (순수 함수): 연속값 오차, 풍향 오차, 범주(운항 판단) 분할표, 선형 보정.
 * 기상 예보 검증에서 흔히 쓰는 지표를 쓴다 (MAE·RMSE·편향·상관, POD·FAR·CSI, 지속성 대비 기술 점수).
 */

export interface ContinuousScore {
  n: number;
  /** 평균 오차 (예보 - 관측) */
  bias: number;
  mae: number;
  rmse: number;
  /** 피어슨 상관 */
  corr: number;
}

type Pair = readonly [number | null | undefined, number | null | undefined];
const valid = (pairs: readonly Pair[]) =>
  pairs.filter((p): p is readonly [number, number] => typeof p[0] === 'number' && typeof p[1] === 'number' && Number.isFinite(p[0]) && Number.isFinite(p[1]));

/** pairs: [예보, 관측] */
export function continuousScore(pairs: readonly Pair[]): ContinuousScore | null {
  const v = valid(pairs);
  const n = v.length;
  if (n < 2) return null;
  let sf = 0;
  let so = 0;
  let se = 0;
  let sa = 0;
  let s2 = 0;
  for (const [f, o] of v) {
    sf += f;
    so += o;
    se += f - o;
    sa += Math.abs(f - o);
    s2 += (f - o) ** 2;
  }
  const mf = sf / n;
  const mo = so / n;
  let c = 0;
  let vf = 0;
  let vo = 0;
  for (const [f, o] of v) {
    c += (f - mf) * (o - mo);
    vf += (f - mf) ** 2;
    vo += (o - mo) ** 2;
  }
  return { n, bias: se / n, mae: sa / n, rmse: Math.sqrt(s2 / n), corr: vf > 0 && vo > 0 ? c / Math.sqrt(vf * vo) : NaN };
}

/** 두 풍향 차이 (0~180°) */
export const angleDiff = (a: number, b: number) => {
  const d = Math.abs(((a - b) % 360) + 360) % 360;
  return d > 180 ? 360 - d : d;
};

/** 풍향 오차: 평균 절대 각도 차이와 45° 안에 든 비율. 바람이 약하면 풍향이 의미 없으므로 관측 풍속 minMs 이상만 */
export function directionScore(rows: readonly { fwd: number | null; owd: number | null; ows: number | null }[], minMs = 2): { n: number; meanAbsDeg: number; within45: number } | null {
  const v = rows.filter((r) => r.fwd !== null && r.owd !== null && r.ows !== null && r.ows >= minMs);
  if (!v.length) return null;
  const d = v.map((r) => angleDiff(r.fwd!, r.owd!));
  return { n: v.length, meanAbsDeg: d.reduce((a, b) => a + b, 0) / v.length, within45: d.filter((x) => x <= 45).length / v.length };
}

export interface Categorical {
  /** 범주 이름 (낮은 것부터) */
  labels: string[];
  /** matrix[예보][관측] 건수 */
  matrix: number[][];
  n: number;
  /** 맞힌 비율 (대각선) */
  accuracy: number;
  /** 기준 범주 이상(event)을: 관측된 것 중 예보가 맞힌 비율 (탐지율, POD) */
  pod: number;
  /** 예보했는데 실제는 아닌 비율 (오경보율, FAR) */
  far: number;
  /** 임계 성공 지수 (CSI) = 적중 / (적중 + 놓침 + 오경보) */
  csi: number;
  /** 관측에서 event 가 나온 비율 */
  baseRate: number;
}

/** thresholds 로 범주를 나눈다 (예: [5, 7] → <5, 5~7, ≥7). event = eventFrom 번째 범주 이상 */
export function categorical(pairs: readonly Pair[], thresholds: readonly number[], labels: string[], eventFrom = 1): Categorical {
  const cat = (x: number) => thresholds.filter((t) => x >= t).length;
  const k = thresholds.length + 1;
  const matrix = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const v = valid(pairs);
  let hit = 0;
  let miss = 0;
  let fa = 0;
  let ev = 0;
  for (const [f, o] of v) {
    const cf = cat(f);
    const co = cat(o);
    matrix[cf][co]++;
    const fe = cf >= eventFrom;
    const oe = co >= eventFrom;
    if (oe) ev++;
    if (fe && oe) hit++;
    else if (!fe && oe) miss++;
    else if (fe && !oe) fa++;
  }
  const n = v.length;
  const diag = matrix.reduce((a, row, i) => a + row[i], 0);
  return {
    labels,
    matrix,
    n,
    accuracy: n ? diag / n : NaN,
    pod: hit + miss ? hit / (hit + miss) : NaN,
    far: hit + fa ? fa / (hit + fa) : NaN,
    csi: hit + miss + fa ? hit / (hit + miss + fa) : NaN,
    baseRate: n ? ev / n : NaN,
  };
}

/** 최소제곱 직선 관측 ≈ a + b·예보 (보정식) */
export function fitLinear(pairs: readonly Pair[]): { a: number; b: number } | null {
  const v = valid(pairs);
  if (v.length < 3) return null;
  const n = v.length;
  const mf = v.reduce((s, p) => s + p[0], 0) / n;
  const mo = v.reduce((s, p) => s + p[1], 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (const [f, o] of v) {
    sxy += (f - mf) * (o - mo);
    sxx += (f - mf) ** 2;
  }
  if (sxx === 0) return null;
  const b = sxy / sxx;
  return { a: mo - b * mf, b };
}

/** 기술 점수: 1 - 오차/기준 오차 (1 = 완벽, 0 = 기준과 같음, 음수 = 기준보다 나쁨) */
export const skill = (err: number, refErr: number) => 1 - err / refErr;

/** 멱법칙 고도 지수: U(z2)/U(z1) = (z2/z1)^α → α */
export const shearExponent = (ratio: number, z1: number, z2: number) => Math.log(ratio) / Math.log(z2 / z1);

/**
 * 분위수 매핑 보정: 학습 기간 예보의 분위수를 관측의 같은 분위수로 옮기는 단조 함수.
 * 선형 회귀와 달리 분포(특히 강풍 꼬리)를 관측과 맞춰, 운항 판단 탐지율을 잃지 않는다.
 * 돌려주는 표는 101개 분위수 [예보값, 관측값] 이고, 그 사이는 선형 보간, 밖은 끝 구간 차이를 유지한다.
 */
export function fitQuantileMap(trainForecast: readonly number[], trainObs: readonly number[], points = 101): [number, number][] {
  const f = [...trainForecast].filter(Number.isFinite).sort((a, b) => a - b);
  const o = [...trainObs].filter(Number.isFinite).sort((a, b) => a - b);
  if (f.length < 2 || o.length < 2) return [];
  const q = (arr: number[], p: number) => {
    const i = (arr.length - 1) * p;
    const lo = Math.floor(i);
    return arr[lo] + (arr[Math.min(lo + 1, arr.length - 1)] - arr[lo]) * (i - lo);
  };
  const table: [number, number][] = [];
  for (let k = 0; k < points; k++) {
    const p = k / (points - 1);
    const fx = q(f, p);
    // 같은 예보값이 여러 분위수에 걸치면 (예: 0m/s) 첫 점만 둔다
    if (table.length && fx <= table[table.length - 1][0]) continue;
    table.push([fx, q(o, p)]);
  }
  return table;
}

export function applyQuantileMap(table: readonly [number, number][], x: number): number {
  if (!table.length) return x;
  if (x <= table[0][0]) return Math.max(0, table[0][1] + (x - table[0][0]));
  const last = table[table.length - 1];
  if (x >= last[0]) return last[1] + (x - last[0]);
  let lo = 0;
  let hi = table.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (table[mid][0] <= x) lo = mid;
    else hi = mid;
  }
  const [x0, y0] = table[lo];
  const [x1, y1] = table[hi];
  return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
}
