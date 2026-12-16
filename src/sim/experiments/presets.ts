/**
 * 미리 정해 둔 실험. 첫 번째 조건이 기준이고, 나머지는 기준과 비교한다.
 * 모든 조건은 같은 시드 목록으로 돌므로 주문이 들어오는 패턴이 같다 (공통 난수).
 */
import type { ExperimentCondition, ExperimentSpec } from './runExperiment';
import { DAEGU_WEATHER } from '../../data/weather';
import { daySummaries, hourIndex, windiestHour, type RealWeatherSpec } from '../weather/realWeather';

const PEAK2 = { kind: 'PEAK', ordersPerMin: 2 } as const;
/** M11 이전 예약 여유 (바람과 무관하게 0) */
const OLD_MARGIN = { windMarginPerMs: 0, windMarginMaxM: 5 } as const;

/** 실제 날씨 실험에 쓸 날짜·시각: 자료에서 고른다 (자료를 다시 받으면 바뀔 수 있음) */
const REAL = (() => {
  const D = DAEGU_WEATHER;
  const days = daySummaries(D);
  const byWind = [...days].sort((a, b) => b.maxWs - a.maxWs);
  // 낮(10~20시) 시각 중 조건에 맞고 score 가 가장 큰 것
  const pick = (ok: (o: number, f: number, r: number) => boolean, score: (o: number, f: number, r: number) => number) => {
    let best: { date: string; startHour: number } | null = null;
    let bestScore = -Infinity;
    for (const { date } of days) {
      for (let h = 10; h <= 20; h++) {
        const i = hourIndex(D, date, h);
        const o = D.ws[i];
        const f = D.fws[i];
        if (o == null || f == null) continue;
        const r = D.prcp[i] ?? 0;
        if (ok(o, f, r) && score(o, f, r) > bestScore) [best, bestScore] = [{ date, startHour: h }, score(o, f, r)];
      }
    }
    return best ?? { date: days[0].date, startHour: 12 };
  };
  return {
    typical: { date: byWind[Math.floor(byWind.length / 2)].date, startHour: 12 },
    windy: { date: byWind[0].date, startHour: windiestHour(D, byWind[0].date) },
    rainy: pick((_o, _f, r) => r > 0, (_o, _f, r) => r),
    /** 운항 판단 경계 (관측 4.5~5.5m/s) 중 예보와 가장 비슷한 시각 둘 */
    border: [0, 1].map((k) => pick((o, f) => o >= 4.5 && o <= 5.5 && (k === 0 ? f >= o : f < o), (o, f) => -Math.abs(f - o))),
    /** 놓침: 예보는 잔잔(≤3.5)했는데 관측은 강풍 */
    miss: pick((o, f) => f <= 3.5, (o, f) => o - f),
    /** 오경보: 예보는 강풍이었는데 관측은 잔잔(≤3) */
    falseAlarm: pick((o) => o <= 3, (o, f) => f - o),
  };
})();

const realCond = (id: string, label: string, realWeather: RealWeatherSpec): ExperimentCondition => ({
  id,
  label,
  realWeather,
  load: { kind: 'PEAK', ordersPerMin: 5 },
  orderMin: 15,
  drainMin: 60,
});
const at = (r: { date: string; startHour: number }) => `${r.date.slice(5)} ${r.startHour}시`;

export const EXPERIMENTS: ExperimentSpec[] = [
  {
    id: 'fleet-modes',
    title: '드론 운영 방식 비교',
    question: '공용 도크(HUB)와 가게 옥상 출발(드론 스루)·공유 드론 추가 중 무엇이 빠른가',
    conditions: [
      { id: 'hub', label: '공용 도크 (HUB)', fleetMode: 'HUB', load: PEAK2, orderMin: 30, drainMin: 60 },
      { id: 'thru', label: '드론 스루 (전속만)', fleetMode: 'THRU', load: PEAK2, orderMin: 30, drainMin: 60 },
      { id: 'thru-shared', label: '드론 스루 + 공유', fleetMode: 'THRU_SHARED', load: PEAK2, orderMin: 30, drainMin: 60 },
    ],
  },
  {
    id: 'wind',
    title: '바람 세기별 안전·처리량',
    question: '평균 풍속이 세지면 이격 위반·추락과 배송 시간이 어떻게 바뀌나 (돌풍 30%)',
    conditions: [0, 4, 6, 8].map((ms) => ({
      id: `wind-${ms}`,
      label: ms === 0 ? '무풍' : `${ms}m/s`,
      load: { kind: 'PEAK', ordersPerMin: 5 } as const,
      orderMin: 15,
      drainMin: 60,
      weather: { windMeanMs: ms, gustiness: ms === 0 ? 0 : 0.3, windFromDeg: 270 },
    })),
  },
  {
    id: 'balcony',
    title: '발코니 도크 보급률',
    question: '발코니 도크가 늘면 스테이션 대기·배송원 병목이 얼마나 줄어드나',
    conditions: [0, 0.5, 1].map((share) => ({
      id: `balcony-${share * 100}`,
      label: `보급률 ${share * 100}%`,
      balconyShare: share,
      load: PEAK2,
      orderMin: 30,
      drainMin: 60,
    })),
  },
  {
    id: 'fleet-size',
    title: '점심 피크 드론 대수',
    question: '배달앱 점심 피크(분당 최대 6건)에서 드론을 늘리면 약속 시간을 더 지키나',
    conditions: [12, 16, 20, 24].map((size) => ({
      id: `size-${size}`,
      label: `${size}대`,
      fleetSize: size,
      load: { kind: 'PLATFORM', peakPerMin: 6, startHour: 11.5 } as const,
      orderMin: 45,
      drainMin: 60,
    })),
  },
  ...[6, 8].map(
    (ms): ExperimentSpec => ({
      id: `wind-ops-${ms}`,
      title: `바람 ${ms}m/s 대응 운영 비교`,
      question: '운항 한계를 순항 고도 돌풍으로 판단(기체 한계)하고, 공중 대신 땅에서 기다리면 추락·처리량이 어떻게 바뀌나',
      conditions: (
        [
          ['base', '기존 (지상 10m 기준만)', { wind: { envelopeGustRatio: null }, traffic: OLD_MARGIN }],
          ['ground', '지상 대기만', { wind: { envelopeGustRatio: null }, traffic: { ...OLD_MARGIN, groundHoldMaxSec: 180 } }],
          ['env85', '기체 한계 85%', { wind: { envelopeGustRatio: 0.85 }, traffic: OLD_MARGIN }],
          ['env85-ground', '기체 한계 85% + 지상 대기', { wind: { envelopeGustRatio: 0.85 }, traffic: { ...OLD_MARGIN, groundHoldMaxSec: 180 } }],
          ['env70', '기체 한계 70%', { wind: { envelopeGustRatio: 0.7 }, traffic: OLD_MARGIN }],
          ['current', '현재 기본값 (한계 85% + 예약 여유)', {}],
        ] as const
      ).map(([id, label, config]) => ({
        id,
        label,
        config,
        load: { kind: 'PEAK', ordersPerMin: 5 } as const,
        orderMin: 15,
        drainMin: 60,
        weather: { windMeanMs: ms, gustiness: 0.3, windFromDeg: 270 },
      })),
    }),
  ),
  {
    id: 'wind-margin-6',
    title: '바람 6m/s 예약 여유 (기체 한계 85%)',
    question: '바람이 셀수록 예약 공간을 넓혀 미리 떨어뜨려 두면 비행 중 근접 회피·비상착륙이 줄어드나',
    conditions: (
      [
        ['m0', '여유 0 (현재)', { windMarginPerMs: 0, windMarginMaxM: 5 }],
        ['m05', '풍속당 0.5m (최대 10)', { windMarginPerMs: 0.5, windMarginMaxM: 10 }],
        ['m1', '풍속당 1m (최대 15)', { windMarginPerMs: 1, windMarginMaxM: 15 }],
      ] as const
    ).map(([id, label, traffic]) => ({
      id,
      label,
      config: { wind: { envelopeGustRatio: 0.85 }, traffic },
      load: { kind: 'PEAK', ordersPerMin: 5 } as const,
      orderMin: 15,
      drainMin: 60,
      weather: { windMeanMs: 6, gustiness: 0.3, windFromDeg: 270 },
    })),
  },
  {
    id: 'real-days',
    title: '실제 날씨 재생 (대구 ASOS 관측)',
    question: '2025년 대구의 평범한 날 낮, 운항 판단 경계의 바람, 가장 센 바람, 가장 센 비 — 실제 관측 날씨에서 운영이 얼마나 버티나',
    conditions: [
      realCond('typical', `평범한 날 ${at(REAL.typical)}`, REAL.typical),
      realCond('border', `경계 바람 ${at(REAL.border[0])}`, REAL.border[0]),
      realCond('windy', `최강풍 ${at(REAL.windy)}`, REAL.windy),
      realCond('rainy', `최다 강수 ${at(REAL.rainy)}`, REAL.rainy),
    ],
  },
  {
    id: 'real-forecast',
    title: '예보를 믿고 돌렸다면 (관측 vs 하루 전 LDPS 예보)',
    question: '예보가 맞은 시각·놓친 시각·오경보 시각을 관측 / 예보 / 보정 예보로 돌려, 예보 오차가 운영 결과 예측을 얼마나 틀리게 하나',
    conditions: (
      [
        ['ok', '경계·예보 맞음', REAL.border[0]],
        ['miss', '놓침', REAL.miss],
        ['fa', '오경보', REAL.falseAlarm],
      ] as const
    ).flatMap(([key, name, r]) =>
      (
        [
          ['obs', '관측'],
          ['fcst', '예보'],
          ['fcst-qm', '보정 예보'],
        ] as const
      ).map(([src, sname]) => realCond(`${key}-${src}`, `${name} ${at(r)} ${sname}`, { ...r, source: src })),
    ),
  },
  {
    id: 'real-gust',
    title: '실제 날씨의 돌풍 가정 민감도',
    question: '관측 돌풍이 없어 모델 돌풍 비율(과대 경향)과 도시 전형값(1.9) 중 무엇을 쓰느냐에 따라, 운항 판단 경계 바람에서 결과가 얼마나 달라지나',
    conditions: REAL.border.flatMap((r, k) =>
      (
        [
          ['urban', '도시 전형 1.9'],
          ['model', '모델 돌풍'],
        ] as const
      ).map(([gust, name]) => realCond(`b${k + 1}-${gust}`, `${at(r)} ${name}`, { ...r, gust })),
    ),
  },
  ...[0, 6].map(
    (ms): ExperimentSpec => ({
      id: `rider-count-${ms}`,
      title: `라이더 수 (${ms ? `바람 ${ms}m/s` : '무풍'})`,
      question: '드론이 못 맡은 주문을 받을 라이더가 몇 명 있어야 하나 — 무제한 가정(M13 까지)과 실제 인원 제한의 차이',
      conditions: (
        [
          ['inf', '무제한 (이전 가정)', null],
          ['r2', '라이더 2명', 2],
          ['r4', '라이더 4명 (기본)', 4],
          ['r8', '라이더 8명', 8],
        ] as const
      ).map(([id, label, count]) => ({
        id,
        label,
        config: { rider: { count } },
        load: { kind: 'PEAK', ordersPerMin: 5 } as const,
        orderMin: 15,
        drainMin: 90,
        ...(ms ? { weather: { windMeanMs: ms, gustiness: 0.3, windFromDeg: 270 } } : {}),
      })),
    }),
  ),
  ...[4, 6].map(
    (ms): ExperimentSpec => ({
      id: `wind-safety-${ms}`,
      title: `바람 ${ms}m/s 남은 사고 줄이기`,
      question: '착륙 대기 중 배터리 방전(비상착륙)과 빌딩풍에 밀린 충돌을: 바람 예비 배터리, 동시 임무 제한, 옆 건물 여유로 줄일 수 있나',
      conditions: (
        [
          ['base', '현재 기본값', {}],
          ['res1', '바람 예비 1%/m/s', { drone: { windReservePerMs: 0.01 } }],
          ['res2', '바람 예비 2%/m/s', { drone: { windReservePerMs: 0.02 } }],
          ['cap8', '동시 임무 8대', { traffic: { windFlightCap: 8 } }],
          ['cap5', '동시 임무 5대', { traffic: { windFlightCap: 5 } }],
          ['side', '옆 건물 여유 1m/(m/s)', { traffic: { windSideClearancePerMs: 1 } }],
          ['combo', '예비 1% + 옆 여유 + 8대', { drone: { windReservePerMs: 0.01 }, traffic: { windSideClearancePerMs: 1, windFlightCap: 8 } }],
        ] as const
      ).map(([id, label, config]) => ({
        id,
        label,
        config,
        load: { kind: 'PEAK', ordersPerMin: 5 } as const,
        orderMin: 15,
        drainMin: 90,
        weather: { windMeanMs: ms, gustiness: 0.3, windFromDeg: 270 },
      })),
    }),
  ),
  ...[4, 6].map(
    (ms): ExperimentSpec => ({
      id: `wake-tracking-${ms}`,
      title: `바람 ${ms}m/s 경로 복원 제어`,
      question: '돌풍·빌딩풍에 밀린 드론이 경로로 돌아오는 제어(복원 가속도, 앞보기 축소)가 건물 충돌을 줄이나',
      conditions: (
        [
          ['base', '현재 기본값 (복원 4 + 앞보기 축소)', {}],
          ['old', '예전 제어 (평소 가속도만)', { drone: { trackAccelMs2: null, trackShrinkLookahead: false } }],
          ['acc6', '복원 가속도 6만', { drone: { trackAccelMs2: 6, trackShrinkLookahead: false } }],
          ['shrink', '앞보기 축소만', { drone: { trackAccelMs2: null } }],
        ] as const
      ).map(([id, label, config]) => ({
        id,
        label,
        config,
        load: { kind: 'PEAK', ordersPerMin: 5 } as const,
        orderMin: 15,
        drainMin: 90,
        weather: { windMeanMs: ms, gustiness: 0.3, windFromDeg: 270 },
      })),
    }),
  ),
  ...[4, 6].map(
    (ms): ExperimentSpec => ({
      id: `pad-guard-${ms}`,
      title: `바람 ${ms}m/s 패드 접근 보호`,
      question: '하강 기둥 확인과 배터리 바닥 쌍의 양보 규칙이 패드 주변 공중 충돌·이격 위반을 줄이나',
      conditions: (
        [
          ['base', '현재 기본값 (보호 켬)', {}],
          ['off', '보호 끔 (예전)', { traffic: { padApproachGuard: false } }],
        ] as const
      ).map(([id, label, config]) => ({
        id,
        label,
        config,
        load: { kind: 'PEAK', ordersPerMin: 5 } as const,
        orderMin: 15,
        drainMin: 90,
        weather: { windMeanMs: ms, gustiness: 0.3, windFromDeg: 270 },
      })),
    }),
  ),
];

export const experimentById = (id: string) => EXPERIMENTS.find((x) => x.id === id);
