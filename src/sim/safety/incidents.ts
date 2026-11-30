/**
 * 사고 분석: 추락·이격 위반·근접(NMAC)·비행금지구역 침범이 일어난 순간의 상황을 기록하고 원인을 분류한다.
 * 엔진이 상황(DroneContext)을 모아 넘기고, 이 파일은 규칙으로 원인을 고르는 순수 함수만 둔다.
 */
import type { Vec3 } from '../types';

export type IncidentKind = 'CRASH' | 'SEPARATION' | 'NEAR_MISS' | 'TFR';

export type CauseCode =
  // 건물·지형
  | 'WIND_DRIFT'
  | 'CORNER_OVERSHOOT'
  | 'LANDING_DIP'
  | 'BALCONY_WALL'
  | 'PATH_THROUGH_BUILDING'
  | 'PAD_TOO_CLOSE'
  | 'HAZARD_PATH'
  // 돌발 상황
  | 'OBSTACLE_UNDETECTED'
  | 'OBSTACLE_TOO_CLOSE'
  | 'INTRUDER_NO_ADSB'
  | 'INTRUDER_IGNORED'
  | 'INTRUDER_HEAD_ON'
  | 'BATTERY'
  | 'NO_LANDING_SITE'
  | 'TFR_LATE'
  // 드론끼리
  | 'RESERVATIONS_OFF'
  | 'HAZARD_RESPONSE'
  | 'UNCHECKED_REPLAN'
  | 'RESERVATION_GAP'
  | 'HOLD_DRIFT'
  | 'SCHEDULE_SLIP'
  | 'TRACK_DEVIATION'
  | 'UNKNOWN';

/** 원인별 이름과 막는 방법 */
export const CAUSE_INFO: Record<CauseCode, { label: string; fix: string }> = {
  WIND_DRIFT: { label: '바람에 밀림', fix: '바람이 셀수록 건물·드론 사이 여유를 늘리거나 운항 기준을 낮춘다' },
  CORNER_OVERSHOOT: { label: '코너·관성으로 경로 이탈', fix: '꺾는 각에 맞춰 속도를 더 줄이거나 웨이포인트를 건물에서 더 띄운다' },
  LANDING_DIP: { label: '착륙 중 패드 높이 아래로 처짐', fix: '착륙 직전 하강 속도를 줄이고 패드 높이를 바닥으로 본다' },
  BALCONY_WALL: { label: '발코니 접근 중 벽에 닿음', fix: '접근 속도를 줄이거나 받침대를 더 내밀고, 진입 바람 기준을 낮춘다' },
  PAD_TOO_CLOSE: { label: '이착륙 지점이 높은 건물에 너무 가까움', fix: '패드·스테이션을 높은 건물에서 더 띄우거나(높이의 10% + 10m 이상), 강풍 때 그 지점을 쓰지 않는다' },
  PATH_THROUGH_BUILDING: { label: '계획 경로가 건물을 지남', fix: '경로 탐색 격자·안전 여유를 확인한다 (계획 단계 오류)' },
  HAZARD_PATH: { label: '돌발 대응 경로가 건물을 지남', fix: '비상 경로도 건물 여유를 지키도록 다시 계획한다' },
  OBSTACLE_UNDETECTED: { label: '지도에 없는 장애물을 늦게 발견', fix: '센서 탐지 거리를 늘리거나 장애물 정보(UTM)를 미리 받는다' },
  OBSTACLE_TOO_CLOSE: { label: '장애물 발견 후 피할 거리 부족', fix: '탐지 즉시 멈추는 정책을 쓰거나 제동 거리보다 탐지 거리를 길게' },
  INTRUDER_NO_ADSB: { label: 'ADS-B 없는 비행체를 센서로만 봄', fix: '센서 거리를 늘리고, 정면 접근이면 멈추지 말고 고도로 피한다' },
  INTRUDER_IGNORED: { label: '침입기 대응 정책이 무시', fix: '대응 정책을 정지·고도 회피로 바꾼다' },
  INTRUDER_HEAD_ON: { label: '정면 접근 침입기를 멈춰서는 못 피함', fix: '정면 접근에는 고도 회피 정책을 쓴다' },
  BATTERY: { label: '배터리 방전', fix: '배터리 여유 기준을 높이고, 급감 시 가까운 곳에 바로 착륙한다' },
  NO_LANDING_SITE: { label: '비상착륙할 곳이 없음', fix: '비상착륙 지점(스테이션·옥상)을 늘린다' },
  TFR_LATE: { label: '비행금지구역 발령을 늦게 앎', fix: '통신 두절 중에는 보수적으로 복귀하고, 발령 즉시 재경로' },
  RESERVATIONS_OFF: { label: '시간-공간 예약이 꺼져 있음', fix: '예약을 켠다' },
  HAZARD_RESPONSE: { label: '돌발 대응으로 예약 없이 경로 변경', fix: '비상 경로도 다른 드론 예약과 겹치는지 확인한다' },
  UNCHECKED_REPLAN: { label: '다시 잡은 예약이 다른 드론과 겹침', fix: '재예약할 때도 다른 드론과 겹치는지 확인하고, 겹치면 대기·고도 변경' },
  RESERVATION_GAP: { label: '예약 칸 경계로 예측끼리도 15m 안', fix: '예약 칸을 촘촘히 하거나 이웃 칸까지 함께 예약한다' },
  HOLD_DRIFT: { label: '양보 대기 중 관성·돌풍으로 밀림', fix: '더 일찍 양보하고, 대기 지점을 상대에게서 떨어뜨린다' },
  SCHEDULE_SLIP: { label: '출발·하역이 늦어져 예약과 어긋남', fix: '늦어지면 예약을 다시 잡는다' },
  TRACK_DEVIATION: { label: '예측 궤적에서 벗어남', fix: '예측과 실제 차이가 커지면 예약을 다시 잡는다' },
  UNKNOWN: { label: '분류되지 않음', fix: '기록된 상황을 직접 확인한다' },
};

export interface DroneContext {
  id: string;
  phase: string;
  role: string;
  /** 지금 구간 종류와 임무 단계 */
  leg: string | null;
  stage: string | null;
  orderId: string | null;
  /** 발코니 배송이면 "107동 23층" */
  dropoff: string | null;
  position: Vec3;
  speedMs: number;
  windMs: number;
  /** 계획 경로에서 벗어난 거리 (수평) */
  crossTrackM: number;
  /** 예약할 때 예측한 위치와 지금 위치의 차이 (예측이 없으면 null) */
  deviationM: number | null;
  /** 예측 위치 (사고 시각) */
  predicted: Vec3 | null;
  holdReason: string | null;
  alert: string | null;
  battery: number;
  /** 마지막으로 예약을 다시 잡은 이유 (출발 때 예약 그대로면 null) */
  replan: string | null;
  replanAgoSec: number | null;
  /** 출발이 예약보다 늦어진 시간 (s) */
  slipSec: number;
  /** 발코니 접근·후퇴 구간인지 */
  balconyLeg: boolean;
  /** 착륙 지점까지 수평 거리 (마지막 하강 구간이면) */
  toLandingM: number | null;
}

export interface Incident {
  id: string;
  t: number;
  kind: IncidentKind;
  title: string;
  droneIds: string[];
  position: Vec3;
  /** 드론 사이 거리 (이격 위반·근접) — 위반이 이어지는 동안 최소값으로 갱신 */
  distM?: number;
  /** 위반이 끝난 시각 (아직이면 없음) */
  endT?: number;
  cause: CauseCode;
  /** 사람이 읽는 원인 설명 */
  explanation: string;
  /** 판단 근거 (숫자) */
  factors: string[];
  hazardId?: string;
  drones: DroneContext[];
  /** 관련 드론의 직전 30초 기록 */
  recent: string[];
}

const f1 = (v: number) => v.toFixed(1);

function droneFactors(c: DroneContext): string[] {
  const out = [`${c.id}: ${c.phase}${c.leg ? `(${c.leg})` : ''}, 속도 ${f1(c.speedMs)}m/s, 고도 ${f1(c.position.z)}m`];
  if (c.windMs > 0.5) out.push(`${c.id} 바람 ${f1(c.windMs)}m/s`);
  if (c.crossTrackM > 1) out.push(`${c.id} 경로 이탈 ${f1(c.crossTrackM)}m`);
  if (c.deviationM !== null && c.deviationM > 2) out.push(`${c.id} 예측 위치와 차이 ${f1(c.deviationM)}m`);
  if (c.holdReason) out.push(`${c.id} 대기 중: ${c.holdReason}`);
  if (c.replan) out.push(`${c.id} ${f1(c.replanAgoSec ?? 0)}초 전 예약 다시 잡음: ${c.replan}`);
  if (c.slipSec > 1) out.push(`${c.id} 출발 ${f1(c.slipSec)}초 늦어짐`);
  if (c.dropoff) out.push(`${c.id} 발코니 ${c.dropoff}`);
  if (c.alert) out.push(`${c.id} 상태: ${c.alert}`);
  return out;
}

/** 건물과 충돌 */
export function classifyBuildingCrash(
  c: DroneContext,
  buildingName: string,
  pathHitsBuilding: boolean,
  column: { onThisRoof: boolean; wallM: number } | null,
): { cause: CauseCode; explanation: string; factors: string[] } {
  const factors = droneFactors(c);
  if (column) factors.push(`이착륙 지점에서 ${buildingName} 벽까지 ${f1(column.wallM)}m`);
  const hazardMode = !!c.alert && /재경로|복귀|비상|전환/.test(c.alert);
  let cause: CauseCode;
  let explanation: string;
  if (c.balconyLeg) {
    cause = 'BALCONY_WALL';
    explanation = `${c.id} 가 ${c.dropoff ?? '발코니'} 도크에 다가가거나 물러나다 ${buildingName} 벽에 닿았습니다 (바람 ${f1(c.windMs)}m/s).`;
  } else if (column?.onThisRoof) {
    cause = 'LANDING_DIP';
    explanation = `${c.id} 가 ${buildingName} 옥상 패드에 내리다 옥상 높이 아래로 처졌습니다.`;
  } else if (column) {
    cause = 'PAD_TOO_CLOSE';
    explanation = `${c.id} 가 ${buildingName} 벽에서 ${f1(column.wallM)}m 떨어진 지점을 수직으로 ${c.phase === 'RETURN' || c.leg === 'TAKEOFF' ? '오르다' : '내려가다'} 바람 ${f1(c.windMs)}m/s 에 밀려 벽에 부딪혔습니다.`;
  } else if (pathHitsBuilding) {
    cause = hazardMode ? 'HAZARD_PATH' : 'PATH_THROUGH_BUILDING';
    explanation = `${c.id} 의 계획 경로 자체가 ${buildingName} 을(를) 지나갑니다${hazardMode ? ' (돌발 대응으로 다시 짠 경로)' : ''}.`;
  } else if (c.crossTrackM > 3 || (c.deviationM ?? 0) > 5 || c.windMs > 6) {
    const windy = c.windMs > 1.5;
    cause = windy ? 'WIND_DRIFT' : 'CORNER_OVERSHOOT';
    explanation = windy
      ? `${c.id} 가 바람 ${f1(c.windMs)}m/s 에 밀려 ${buildingName} 에 부딪혔습니다 (경로 이탈 ${f1(c.crossTrackM)}m, 예측 위치와 ${f1(c.deviationM ?? 0)}m).`
      : `${c.id} 가 꺾으면서 관성으로 경로에서 ${f1(c.crossTrackM)}m 벗어나 ${buildingName} 에 부딪혔습니다.`;
  } else {
    cause = hazardMode ? 'HAZARD_PATH' : 'UNKNOWN';
    explanation = `${c.id} 가 ${buildingName} 에 부딪혔습니다. 경로 이탈이 작아 원인을 특정하지 못했습니다.`;
  }
  return { cause, explanation, factors };
}

/** 드론끼리 이격 위반·공중 충돌 */
export function classifySeparation(a: DroneContext, b: DroneContext, distM: number, minSepM: number, reservationsOn: boolean): { cause: CauseCode; explanation: string; factors: string[] } {
  const factors = [`거리 ${f1(distM)}m (기준 ${minSepM}m)`, ...droneFactors(a), ...droneFactors(b)];
  const predDist = a.predicted && b.predicted ? Math.hypot(a.predicted.x - b.predicted.x, a.predicted.y - b.predicted.y, a.predicted.z - b.predicted.z) : null;
  if (predDist !== null) factors.push(`예측 위치끼리 거리 ${f1(predDist)}m`);
  const hazard = [a, b].find((c) => (c.holdReason && !/근접 드론/.test(c.holdReason)) || (!!c.alert && /재경로|복귀|비상|전환|통신/.test(c.alert)));
  if (!reservationsOn) return { cause: 'RESERVATIONS_OFF', explanation: `시간-공간 예약이 꺼져 있어 ${a.id}·${b.id} 가 서로 모르고 날았습니다.`, factors };
  if (hazard) return { cause: 'HAZARD_RESPONSE', explanation: `${hazard.id} 가 돌발 대응(${hazard.holdReason ?? hazard.alert})으로 다른 드론 예약을 확인하지 않고 움직였습니다.`, factors };
  if (predDist !== null && predDist < minSepM) {
    const re = [a, b].find((c) => c.replan);
    if (re) return { cause: 'UNCHECKED_REPLAN', explanation: `${re.id} 가 ${f1(re.replanAgoSec ?? 0)}초 전 "${re.replan}" 때문에 예약을 다시 잡았는데, 그 예약이 상대와 겹쳤습니다 (예측끼리도 ${f1(predDist)}m).`, factors };
    return { cause: 'RESERVATION_GAP', explanation: `두 드론의 예약은 겹치지 않았지만 예측 위치끼리도 ${f1(predDist)}m 였습니다 (예약 칸 경계).`, factors };
  }
  // 예측대로였다면 떨어져 있었다: 누가 왜 벗어났나
  const dev = [a, b].sort((x, y) => (y.deviationM ?? 0) - (x.deviationM ?? 0))[0];
  if (dev.holdReason && /근접 드론/.test(dev.holdReason))
    return { cause: 'HOLD_DRIFT', explanation: `${dev.id} 가 양보 대기로 멈추는 동안 관성·돌풍으로 ${f1(dev.deviationM ?? 0)}m 밀려 상대 쪽으로 갔습니다.`, factors };
  if (dev.slipSec > 1) return { cause: 'SCHEDULE_SLIP', explanation: `${dev.id} 의 출발이 ${f1(dev.slipSec)}초 늦어져 예약한 시간과 위치가 어긋났습니다.`, factors };
  if (dev.windMs > 1.5) return { cause: 'WIND_DRIFT', explanation: `${dev.id} 가 바람 ${f1(dev.windMs)}m/s 에 예측 위치에서 ${f1(dev.deviationM ?? 0)}m 벗어났습니다.`, factors };
  return { cause: 'TRACK_DEVIATION', explanation: `${dev.id} 가 예측 위치에서 ${f1(dev.deviationM ?? 0)}m 벗어났습니다.`, factors };
}

/** 돌발 상황·배터리로 인한 추락 */
export function classifyHazardCrash(
  c: DroneContext,
  kind: 'OBSTACLE' | 'INTRUDER' | 'BATTERY' | 'NO_SITE',
  info: { discoveredAtM?: number | null; brakingM?: number; adsb?: boolean; policy?: string; headOn?: boolean; sensorM?: number },
): { cause: CauseCode; explanation: string; factors: string[] } {
  const factors = droneFactors(c);
  if (kind === 'OBSTACLE') {
    if (info.discoveredAtM === null || info.discoveredAtM === undefined) {
      factors.push(`센서 탐지 거리 ${info.sensorM ?? '-'}m`);
      return { cause: 'OBSTACLE_UNDETECTED', explanation: `${c.id} 가 지도에 없는 장애물을 센서로 찾기 전에 부딪혔습니다.`, factors };
    }
    factors.push(`발견 거리 ${f1(info.discoveredAtM)}m, 제동 거리 약 ${f1(info.brakingM ?? 0)}m`);
    return { cause: 'OBSTACLE_TOO_CLOSE', explanation: `${c.id} 가 장애물을 ${f1(info.discoveredAtM)}m 앞에서 발견했지만 피하지 못했습니다.`, factors };
  }
  if (kind === 'INTRUDER') {
    factors.push(`ADS-B ${info.adsb ? '있음' : '없음'}, 대응 정책 ${info.policy}`);
    if (info.policy === 'IGNORE') return { cause: 'INTRUDER_IGNORED', explanation: `대응 정책이 "무시"라 ${c.id} 가 침입기를 피하지 않았습니다.`, factors };
    if (!info.adsb) return { cause: 'INTRUDER_NO_ADSB', explanation: `ADS-B 신호가 없는 비행체를 ${c.id} 센서(${info.sensorM}m)로 늦게 봤습니다.`, factors };
    if (info.headOn) return { cause: 'INTRUDER_HEAD_ON', explanation: `정면으로 다가오는 비행체를 ${c.id} 가 멈춰서 기다렸지만 상대가 그대로 왔습니다.`, factors };
    return { cause: 'INTRUDER_HEAD_ON', explanation: `${c.id} 가 침입기를 피하지 못했습니다.`, factors };
  }
  if (kind === 'BATTERY') return { cause: 'BATTERY', explanation: `${c.id} 의 배터리가 비행 중 0% 가 됐습니다.`, factors };
  return { cause: 'NO_LANDING_SITE', explanation: `${c.id} 가 비상착륙할 곳을 찾지 못했습니다.`, factors };
}

/** 원인별 건수 (많은 순) */
export function summarizeIncidents(list: readonly Incident[]): { cause: CauseCode; label: string; fix: string; crashes: number; others: number }[] {
  const m = new Map<CauseCode, { crashes: number; others: number }>();
  for (const i of list) {
    const e = m.get(i.cause) ?? { crashes: 0, others: 0 };
    if (i.kind === 'CRASH') e.crashes++;
    else e.others++;
    m.set(i.cause, e);
  }
  return [...m.entries()]
    .map(([cause, v]) => ({ cause, label: CAUSE_INFO[cause].label, fix: CAUSE_INFO[cause].fix, ...v }))
    .sort((x, y) => y.crashes - x.crashes || y.others - x.others);
}

/** 사고 보고서 (마크다운) */
export function incidentReport(list: readonly Incident[], mapName: string): string {
  const lines = [`# 사고 보고서 — ${mapName}`, '', `사고·위반 ${list.length}건 (추락 ${list.filter((i) => i.kind === 'CRASH').length}건)`, '', '## 원인별', ''];
  lines.push('| 원인 | 추락 | 위반·근접 | 막는 방법 |', '|---|---|---|---|');
  for (const s of summarizeIncidents(list)) lines.push(`| ${s.label} | ${s.crashes} | ${s.others} | ${s.fix} |`);
  lines.push('', '## 기록', '');
  for (const i of list) {
    lines.push(`### T+${i.t.toFixed(1)}s ${i.title}`, '', `- 원인: **${CAUSE_INFO[i.cause].label}** — ${i.explanation}`, `- 위치: (${i.position.x.toFixed(0)}, ${i.position.y.toFixed(0)}, ${i.position.z.toFixed(0)})`);
    for (const f of i.factors) lines.push(`- ${f}`);
    if (i.recent.length) lines.push('- 직전 기록:', ...i.recent.map((r) => `  - ${r}`));
    lines.push('');
  }
  return lines.join('\n');
}
