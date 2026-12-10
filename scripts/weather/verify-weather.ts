/**
 * 기상청 예보 정확도 검증 → docs/weather-accuracy.md
 *
 *   npm run weather:verify                       # data-raw/weather/ 의 가장 최근 파일
 *   npm run weather:verify -- --file data-raw/weather/daegu-2025-03-15-2025-10-15.json
 *
 * 비교 기준(관측): 기상청 대구 ASOS 시간자료. 예보: LDPS(국지)·GDPS(전구) 발표 시점별.
 * 기준 예측: 지속성(24시간 전 관측이 그대로), 기후값(학습 기간의 같은 시각 평균).
 * 보정: 앞 기간(학습)으로 관측 ≈ a + b·예보 를 맞추고 뒷 기간(검증)에서 효과를 본다.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultConfig } from '../../src/sim/config';
import { kmhToMs } from '../../src/sim/util/units';
import { applyQuantileMap, categorical, continuousScore, directionScore, fitLinear, fitQuantileMap, shearExponent, skill } from '../../src/sim/weather/verify';
import { simGustFactor } from '../../src/sim/weather/gust';
import type { WeatherHour } from './fetch-weather';

const SPLIT = '2025-07-01T00:00'; // 이전 = 학습, 이후 = 검증
/** 운항 판단 범주 (지상 10m 평균 풍속, m/s): M11 기본 설정(기체 한계 85%, 돌풍 30%)에서 높은 경로가 막히기 시작 ~5, 가장 낮은 경로도 막힘 ~7 */
const OPS = { thresholds: [5, 7], labels: ['정상 (<5)', '제한 (5~7)', '중단 (≥7)'] };

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : '-');
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '-');
const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(0)}%` : '-');

function main() {
  const dir = join(process.cwd(), 'data-raw', 'weather');
  const file = arg('file') ?? join(dir, readdirSync(dir).filter((f) => f.endsWith('.json')).sort().pop()!);
  const data = JSON.parse(readFileSync(file, 'utf8')) as { station: { name: string }; from: string; to: string; hours: WeatherHour[]; source: Record<string, string> };
  const H = data.hours;
  const byT = new Map(H.map((h) => [h.t, h]));
  const prevDay = (t: string) => {
    const d = new Date(`${t}:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return byT.get(d.toISOString().slice(0, 13) + ':00');
  };
  const train = H.filter((h) => h.t < SPLIT);
  const test = H.filter((h) => h.t >= SPLIT);

  // 기후값: 학습 기간의 시각별 평균 풍속
  const clim = new Array<number>(24).fill(0);
  const climN = new Array<number>(24).fill(0);
  for (const h of train) {
    if (h.obs?.ws == null) continue;
    const hr = Number(h.t.slice(11, 13));
    clim[hr] += h.obs.ws;
    climN[hr]++;
  }
  for (let i = 0; i < 24; i++) clim[i] /= climN[i] || 1;

  const sources: { id: string; label: string; ws: (h: WeatherHour) => number | null | undefined; wd?: (h: WeatherHour) => number | null | undefined; temp?: (h: WeatherHour) => number | null | undefined; prcp?: (h: WeatherHour) => number | null | undefined }[] = [];
  for (const [m, name] of [
    ['kma_ldps', 'LDPS 국지 1.5km'],
    ['kma_gdps', 'GDPS 전구 10km'],
  ] as const) {
    for (const [lead, lname] of [
      ['d0', '당일'],
      ['d1', '하루 전'],
      ['d2', '이틀 전'],
    ] as const) {
      if (!H.some((h) => h.fcst[m]?.[lead])) continue;
      sources.push({
        id: `${m}.${lead}`,
        label: `${name} · ${lname} 발표`,
        ws: (h) => h.fcst[m]?.[lead]?.ws,
        wd: (h) => h.fcst[m]?.[lead]?.wd,
        temp: (h) => h.fcst[m]?.[lead]?.temp,
        prcp: (h) => h.fcst[m]?.[lead]?.prcp,
      });
    }
  }
  sources.push({ id: 'persist', label: '기준: 24시간 전 관측 그대로', ws: (h) => prevDay(h.t)?.obs?.ws, wd: (h) => prevDay(h.t)?.obs?.wd, temp: (h) => prevDay(h.t)?.obs?.temp });
  sources.push({ id: 'clim', label: '기준: 같은 시각 평균 (학습 기간)', ws: (h) => clim[Number(h.t.slice(11, 13))] });

  const wsPairs = (s: (typeof sources)[number], hs: readonly WeatherHour[]) => hs.map((h) => [s.ws(h), h.obs?.ws] as const);
  const persistAll = continuousScore(wsPairs(sources.find((s) => s.id === 'persist')!, H))!;

  const L: string[] = [];
  L.push(`# 기상청 예보 정확도 검증 — ${data.station.name}`, '');
  L.push(`기간 ${data.from} ~ ${data.to} (시간별 ${H.length}건, KST). 관측: ${data.source.obs}. 예보: ${data.source.fcst}.`, '');
  L.push('`npm run weather:fetch && npm run weather:verify` 로 다시 만듭니다. 오차 = 예보 − 관측.', '');

  // 1. 풍속
  L.push('## 1. 지상 10m 풍속 (m/s)', '');
  L.push('| 예보 | 건수 | 편향 | MAE | RMSE | 상관 | 지속성 대비 기술 |', '|---|---|---|---|---|---|---|');
  const wsScores = new Map<string, ReturnType<typeof continuousScore>>();
  for (const s of sources) {
    const sc = continuousScore(wsPairs(s, H));
    wsScores.set(s.id, sc);
    if (!sc) continue;
    L.push(`| ${s.label} | ${sc.n} | ${f2(sc.bias)} | ${f2(sc.mae)} | ${f2(sc.rmse)} | ${f2(sc.corr)} | ${s.id === 'persist' ? '-' : f2(skill(sc.mae, persistAll.mae))} |`);
  }
  const obsWs = H.map((h) => h.obs?.ws).filter((x): x is number => x != null);
  L.push('', `관측 평균 ${f2(obsWs.reduce((a, b) => a + b, 0) / obsWs.length)}m/s. 기술 점수 = 1 − MAE/지속성 MAE (0 보다 크면 지속성보다 낫다).`, '');

  // 2. 풍향
  L.push('## 2. 풍향 (관측 2m/s 이상)', '');
  L.push('| 예보 | 건수 | 평균 각도 오차 | 45° 안 |', '|---|---|---|---|');
  for (const s of sources) {
    if (!s.wd) continue;
    const sc = directionScore(H.map((h) => ({ fwd: s.wd!(h) ?? null, owd: h.obs?.wd ?? null, ows: h.obs?.ws ?? null })));
    if (sc) L.push(`| ${s.label} | ${sc.n} | ${f1(sc.meanAbsDeg)}° | ${pct(sc.within45)} |`);
  }
  L.push('');

  // 3. 기온·강수
  L.push('## 3. 기온 (°C)·강수 여부', '');
  L.push('| 예보 | 기온 편향 | 기온 MAE | 강수 탐지율 | 강수 오경보율 |', '|---|---|---|---|---|');
  for (const s of sources) {
    if (!s.temp) continue;
    const t = continuousScore(H.map((h) => [s.temp!(h), h.obs?.temp] as const));
    const p = s.prcp ? categorical(H.map((h) => [s.prcp!(h), h.obs?.prcp] as const), [0.1], ['없음', '있음']) : null;
    L.push(`| ${s.label} | ${t ? f2(t.bias) : '-'} | ${t ? f2(t.mae) : '-'} | ${p ? pct(p.pod) : '-'} | ${p ? pct(p.far) : '-'} |`);
  }
  L.push('', '강수: 관측 0mm 초과 / 예보 0.1mm 이상을 "있음"으로.', '');

  // 4. 운항 판단
  L.push('## 4. 운항 판단 적중 (지상 10m 평균 풍속 기준)', '');
  const obsCat = categorical(H.map((h) => [h.obs?.ws, h.obs?.ws] as const), OPS.thresholds, OPS.labels);
  L.push(
    `범주: ${OPS.labels.join(' / ')}. 경계는 M11 기본 설정(기체 한계 85%, 돌풍 30%)에서 높은 경로가 막히기 시작하는 풍속과 가장 낮은 경로까지 막히는 풍속입니다.`,
    '',
    `**관측 기준 실제 빈도**: ${OPS.labels.map((l, i) => `${l} ${obsCat.matrix[i][i]}시간 (${pct(obsCat.matrix[i][i] / obsCat.n)})`).join(', ')}`,
    '',
  );
  L.push('| 예보 | 맞힌 비율 | "제한 이상" 탐지율 | 오경보율 | CSI |', '|---|---|---|---|---|');
  for (const s of sources) {
    const c = categorical(wsPairs(s, H), OPS.thresholds, OPS.labels);
    L.push(`| ${s.label} | ${pct(c.accuracy)} | ${pct(c.pod)} | ${pct(c.far)} | ${f2(c.csi)} |`);
  }
  L.push('');

  // 5. 보정
  L.push(`## 5. 풍속 보정 (학습 ~${SPLIT.slice(0, 10)}, 검증 이후)`, '');
  L.push('검증 기간 기준. 선형 = 관측 ≈ a + b·예보 (최소제곱), 분위수 = 학습 기간 예보 분포를 관측 분포에 맞춤.', '');
  L.push('| 예보 | MAE 원래 / 선형 / 분위수 | 편향 원래 / 선형 / 분위수 | "제한 이상" 탐지율 원래 / 선형 / 분위수 | 오경보율 원래 / 선형 / 분위수 |', '|---|---|---|---|---|');
  const corrections: Record<string, { a: number; b: number }> = {};
  const qmaps: Record<string, [number, number][]> = {};
  for (const s of sources.filter((x) => x.id.startsWith('kma'))) {
    const tr = wsPairs(s, train).filter((p): p is readonly [number, number] => p[0] != null && p[1] != null);
    const fit = fitLinear(tr);
    if (!fit) continue;
    corrections[s.id] = fit;
    const qm = fitQuantileMap(tr.map((p) => p[0]), tr.map((p) => p[1]));
    qmaps[s.id] = qm;
    const raw = wsPairs(s, test);
    const lin = raw.map(([f, o]) => [f == null ? f : Math.max(0, fit.a + fit.b * f), o] as const);
    const qq = raw.map(([f, o]) => [f == null ? f : applyQuantileMap(qm, f), o] as const);
    const sc = [raw, lin, qq].map((x) => continuousScore(x)!);
    const cc = [raw, lin, qq].map((x) => categorical(x, OPS.thresholds, OPS.labels));
    L.push(
      `| ${s.label} | ${sc.map((x) => f2(x.mae)).join(' / ')} | ${sc.map((x) => f2(x.bias)).join(' / ')} | ${cc.map((x) => pct(x.pod)).join(' / ')} | ${cc.map((x) => pct(x.far)).join(' / ')} |`,
    );
  }
  L.push('', '선형 보정은 평균 오차를 가장 많이 줄이지만 예보를 평균 쪽으로 당겨 강풍을 거의 못 잡습니다(회귀의 평균 회귀). 운항 판단용으로는 분위수 보정을 씁니다.', '');

  // 6. 시뮬레이터 바람 모델
  L.push('## 6. 시뮬레이터 바람 모델 점검', '');
  const shear = H.filter((h) => h.ws50 != null && (h.fcst.kma_gdps?.d0?.ws ?? 0) >= 3).map((h) => h.ws50! / h.fcst.kma_gdps!.d0!.ws!);
  shear.sort((a, b) => a - b);
  const med = (a: number[]) => a[Math.floor(a.length / 2)];
  const alphaData = shearExponent(med(shear), 10, 50);
  const alphaSim = defaultConfig.wind.shearExponent;
  L.push(
    `- **고도 시어**: GDPS 50m/10m 풍속비 중앙값 ${f2(med(shear))} (10m 3m/s 이상 ${shear.length}시간) → 멱법칙 지수 α = ${f2(alphaData)}. 시뮬레이터 α = ${alphaSim} (50m/10m 비 ${f2(5 ** alphaSim)}). ` +
      `GDPS 는 10km 격자라 도심 거칠기를 덜 반영하므로 실제 도심 α 는 이보다 클 가능성이 높습니다.`,
  );
  const gf = H.filter((h) => (h.fcst.kma_ldps?.d0?.ws ?? 0) >= 3 && h.fcst.kma_ldps?.d0?.gust != null).map((h) => h.fcst.kma_ldps!.d0!.gust! / h.fcst.kma_ldps!.d0!.ws!);
  gf.sort((a, b) => a - b);
  const sim = [0, 0.3, 0.5, 0.8, 1].map((g) => [g, simGustFactor(g)] as const);
  L.push(
    `- **돌풍 계수**: LDPS 예보 돌풍/평균풍 중앙값 ${f2(med(gf))} (10m 3m/s 이상 ${gf.length}시간, 90% ${f2(gf[Math.floor(gf.length * 0.9)])}). ` +
      `시뮬레이터 돌풍 과정의 1시간 최대 순간풍/평균: ${sim.map(([g, r]) => `세기 ${g} → ${f2(r)}`).join(', ')}. ` +
      `모델 돌풍은 진단값이라 과대 경향이 있고, 관측 돌풍(ASOS 순간최대풍속)은 공공데이터포털 키가 있어야 받을 수 있어 아직 검증하지 못했습니다.`,
  );
  const lim = (defaultConfig.wind.envelopeGustRatio ?? 0.85) * kmhToMs(defaultConfig.drone.maxAirspeedKmh);
  const stopAt = (gustFactor: number) => lim / (6 ** alphaSim * gustFactor); // 가장 낮은 쌍(최고 60m)
  L.push(
    `- **운항 중단 풍속의 돌풍 민감도** (가장 낮은 경로 최고 60m, 기체 한계 ${f1(lim)}m/s): 돌풍 계수 1.45 → 지상 ${f1(stopAt(1.45))}m/s, 2.0 → ${f1(stopAt(2))}m/s, ${f2(med(gf))}(모델 중앙값) → ${f1(stopAt(med(gf)))}m/s. ` +
      `관측 기준 그 이상인 시간: ${[1.45, 2, med(gf)].map((g) => `${pct(obsWs.filter((w) => w >= stopAt(g)).length / obsWs.length)}`).join(' / ')}.`,
  );
  L.push('');


  writeFileSync(join(process.cwd(), 'docs', 'weather-accuracy.md'), L.join('\n'));
  writeFileSync(join(process.cwd(), 'data-raw', 'weather', 'corrections.json'), JSON.stringify({ split: SPLIT, linear: corrections, quantile: qmaps, shearAlphaGdps: alphaData, gustFactorLdpsMedian: med(gf) }));
  console.log(L.join('\n'));
}

main();
