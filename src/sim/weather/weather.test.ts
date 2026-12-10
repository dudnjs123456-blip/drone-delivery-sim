import { describe, expect, it } from 'vitest';
import { applyQuantileMap, angleDiff, categorical, continuousScore, directionScore, fitLinear, fitQuantileMap, shearExponent, skill } from './verify';
import { GUST_FACTOR_TABLE, gustinessFromFactor, simGustFactor } from './gust';
import { availableDates, hourIndex, replaySteps, weatherAtIndex, type RealWeatherData } from './realWeather';
import { DAEGU_WEATHER } from '../../data/weather';
import { runOnce } from '../experiments/runExperiment';
import { defaultConfig } from '../config';
import { defaultMap } from '../map/defaultMap';

describe('예보 검증 지표', () => {
  it('연속값: 편향·MAE·RMSE·상관', () => {
    const s = continuousScore([
      [2, 1],
      [3, 2],
      [4, 3],
      [null, 5],
    ])!;
    expect(s.n).toBe(3);
    expect(s.bias).toBeCloseTo(1);
    expect(s.mae).toBeCloseTo(1);
    expect(s.rmse).toBeCloseTo(1);
    expect(s.corr).toBeCloseTo(1);
    expect(continuousScore([[1, 1]])).toBeNull();
  });

  it('풍향 차이는 0~180° (360° 넘어감 처리), 약한 바람은 뺀다', () => {
    expect(angleDiff(350, 10)).toBeCloseTo(20);
    expect(angleDiff(10, 190)).toBeCloseTo(180);
    const d = directionScore([
      { fwd: 350, owd: 10, ows: 5 },
      { fwd: 90, owd: 270, ows: 1 }, // 약한 바람 → 제외
      { fwd: 100, owd: 180, ows: 3 },
    ])!;
    expect(d.n).toBe(2);
    expect(d.meanAbsDeg).toBeCloseTo(50);
    expect(d.within45).toBeCloseTo(0.5);
  });

  it('범주 분할표: POD·FAR·CSI', () => {
    // [예보, 관측], 임계 5 → event = 5 이상
    const c = categorical(
      [
        [6, 6], // 적중
        [6, 3], // 오경보
        [3, 6], // 놓침
        [3, 3], // 정상 맞춤
      ],
      [5],
      ['정상', '제한'],
    );
    expect(c.matrix).toEqual([
      [1, 1],
      [1, 1],
    ]);
    expect(c.accuracy).toBeCloseTo(0.5);
    expect(c.pod).toBeCloseTo(0.5);
    expect(c.far).toBeCloseTo(0.5);
    expect(c.csi).toBeCloseTo(1 / 3);
    expect(c.baseRate).toBeCloseTo(0.5);
  });

  it('선형 보정·기술 점수·시어 지수', () => {
    const fit = fitLinear([
      [0, 1],
      [2, 2],
      [4, 3],
    ])!;
    expect(fit.a).toBeCloseTo(1);
    expect(fit.b).toBeCloseTo(0.5);
    expect(skill(0.5, 1)).toBeCloseTo(0.5);
    // 10m → 50m 에서 풍속이 50^α/10^α 배
    expect(shearExponent(5 ** 0.22, 10, 50)).toBeCloseTo(0.22);
  });

  it('분위수 보정: 분포를 관측에 맞추고 단조, 꼬리는 그대로 이어 간다', () => {
    // 예보가 관측보다 늘 1.5배 + 0.5 크다
    const obs = Array.from({ length: 500 }, (_, i) => (i / 499) * 8);
    const fc = obs.map((o) => o * 1.5 + 0.5);
    const qm = fitQuantileMap(fc, obs);
    for (const o of [0.5, 2, 4, 7]) expect(applyQuantileMap(qm, o * 1.5 + 0.5)).toBeCloseTo(o, 1);
    for (let i = 1; i < qm.length; i++) expect(qm[i][0]).toBeGreaterThan(qm[i - 1][0]);
    // 범위 밖: 끝 값에서 같은 차이로
    expect(applyQuantileMap(qm, 12.5 + 2)).toBeCloseTo(8 + 2, 1);
    expect(applyQuantileMap(qm, 0)).toBe(0);
    expect(applyQuantileMap([], 3)).toBe(3);
  });
});

describe('돌풍 계수 ↔ 엔진 돌풍 세기', () => {
  it('표가 엔진 돌풍 과정과 맞는다 (설정을 바꾸면 표를 다시 만들 것)', () => {
    for (const g of [0, 0.3, 0.8]) expect(simGustFactor(g, 10)).toBeCloseTo(GUST_FACTOR_TABLE[g * 10], 0);
  });

  it('역변환은 단조이고 0~1 로 잘린다', () => {
    expect(gustinessFromFactor(1)).toBe(0);
    expect(gustinessFromFactor(0.5)).toBe(0);
    expect(gustinessFromFactor(5)).toBe(1);
    expect(gustinessFromFactor(GUST_FACTOR_TABLE[3])).toBeCloseTo(0.3);
    expect(gustinessFromFactor(1.9)).toBeGreaterThan(gustinessFromFactor(1.5));
  });
});

describe('실제 날씨 재생', () => {
  const tiny: RealWeatherData = {
    station: { name: 'test' },
    start: '2025-01-01T22:00',
    hours: 28,
    source: {},
    qmapLdpsD1: [
      [0, 0],
      [10, 5],
    ],
    ws: Array.from({ length: 28 }, (_, i) => (i === 3 ? null : i / 4)),
    wd: new Array(28).fill(180),
    temp: new Array(28).fill(3),
    prcp: Array.from({ length: 28 }, (_, i) => (i === 4 ? 5 : 0)),
    fws: new Array(28).fill(4),
    fwd: new Array(28).fill(200),
    fgust: new Array(28).fill(10),
    fprcp: new Array(28).fill(0),
    fvisKm: new Array(28).fill(30),
  };

  it('날짜·시각 → 칸 번호, 하루가 다 있는 날만 목록에', () => {
    expect(hourIndex(tiny, '2025-01-01', 22)).toBe(0);
    expect(hourIndex(tiny, '2025-01-02', 0)).toBe(2);
    expect(hourIndex(tiny, '2025-01-01', 0)).toBe(-1);
    expect(availableDates(tiny)).toEqual(['2025-01-02']);
  });

  it('관측/예보/보정 예보, 빈 관측은 예보로 메움, 비는 시정을 낮춤', () => {
    const o = weatherAtIndex(tiny, 2)!;
    expect(o.windMeanMs).toBeCloseTo(0.5);
    expect(o.windFromDeg).toBe(180);
    expect(o.tempC).toBe(3);
    expect(weatherAtIndex(tiny, 3)!.windMeanMs).toBe(4); // 관측 빈칸 → 예보
    expect(weatherAtIndex(tiny, 2, 'fcst')!.windMeanMs).toBe(4);
    expect(weatherAtIndex(tiny, 2, 'fcst')!.windFromDeg).toBe(200);
    expect(weatherAtIndex(tiny, 2, 'fcst-qm')!.windMeanMs).toBeCloseTo(2);
    const rain = weatherAtIndex(tiny, 4)!;
    expect(rain.rainMmH).toBe(5);
    expect(rain.visibilityM).toBeLessThan(5000);
    // 돌풍: 모델 비율 10/4 = 2.5 → 0.9 근처, 도시 전형 1.9 → 0.5 근처
    expect(weatherAtIndex(tiny, 2, 'obs', 'model')!.gustiness).toBeGreaterThan(0.85);
    expect(weatherAtIndex(tiny, 2, 'obs', 'urban')!.gustiness).toBeCloseTo(0.55, 1);
    expect(weatherAtIndex(tiny, 99)).toBeNull();
  });

  it('재생 단계는 1시간 간격', () => {
    const st = replaySteps(tiny, { date: '2025-01-02', startHour: 1 }, 3);
    expect(st.map((s) => s.atSec)).toEqual([0, 3600, 7200]);
    expect(st[0].label).toContain('2025-01-02 01시');
    expect(replaySteps(tiny, { date: '2024-01-01', startHour: 0 }, 3)).toEqual([]);
  });

  it('번들된 대구 자료는 관측이 다 차 있다', () => {
    expect(DAEGU_WEATHER.hours).toBeGreaterThan(5000);
    expect(DAEGU_WEATHER.ws.filter((x) => x == null).length).toBe(0);
    expect(DAEGU_WEATHER.qmapLdpsD1.length).toBeGreaterThan(10);
  });

  it('실험 조건으로 돌리면 시간마다 날씨가 바뀐다', () => {
    const map = defaultMap;
    const r = runOnce(map, defaultConfig, { id: 'x', label: 'x', load: { kind: 'PEAK', ordersPerMin: 2 }, orderMin: 2, drainMin: 30, realWeather: { date: '2025-03-16', startHour: 20 } }, 1);
    expect(r.created).toBeGreaterThan(0);
    expect(() =>
      runOnce(map, defaultConfig, { id: 'y', label: 'y', load: { kind: 'PEAK', ordersPerMin: 2 }, orderMin: 1, drainMin: 1, realWeather: { date: '2020-01-01', startHour: 0 } }, 1),
    ).toThrow(/자료 없음/);
  });
});
