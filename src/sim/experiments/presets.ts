/**
 * 미리 정해 둔 실험. 첫 번째 조건이 기준이고, 나머지는 기준과 비교한다.
 * 모든 조건은 같은 시드 목록으로 돌므로 주문이 들어오는 패턴이 같다 (공통 난수).
 */
import type { ExperimentSpec } from './runExperiment';

const PEAK2 = { kind: 'PEAK', ordersPerMin: 2 } as const;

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
];

export const experimentById = (id: string) => EXPERIMENTS.find((x) => x.id === id);
