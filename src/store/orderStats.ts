/**
 * 주문 구간 정의, 대시보드 집계, CSV 내보내기. 엔진·스토어 싱글턴에 의존하지 않는 순수 함수만 둔다.
 */
import type { MapData, Order } from '@/sim/types';

/** 주문 한 건의 구간: 시각 from → to 사이 (s) */
export const ORDER_SEGMENTS = [
  { key: 'kitchenWait', label: '주방 대기', from: 'created', to: 'cookStart', color: '#94a3b8' },
  { key: 'cook', label: '조리', from: 'cookStart', to: 'cookDone', color: '#f97316' },
  { key: 'pack', label: '포장', from: 'cookDone', to: 'packDone', color: '#a16207' },
  { key: 'carryWait', label: '운반 대기', from: 'packDone', to: 'pickedUp', color: '#d6d3d1' },
  { key: 'carry', label: '도크·패드까지', from: 'pickedUp', to: 'atDock', color: '#db2777' },
  { key: 'droneWait', label: '드론 대기', from: 'atDock', to: 'loadStart', color: '#64748b' },
  { key: 'load', label: '적재', from: 'loadStart', to: 'takeoff', color: '#7c3aed' },
  { key: 'flight', label: '비행', from: 'takeoff', to: 'landed', color: '#0284c7' },
  { key: 'stationWait', label: '스테이션 대기', from: 'landed', to: 'courierPickup', color: '#0d9488' },
  { key: 'lastMile', label: '문 앞까지', from: 'courierPickup', to: 'delivered', color: '#16a34a' },
] as const;
export type SegmentKey = (typeof ORDER_SEGMENTS)[number]['key'];

/** 기획 문서의 5개 큰 구간 (세부 구간을 묶음). 색은 검증한 범주 팔레트 1~5번을 순서대로 (인접 색약 ΔE ≥ 9) */
export const SEGMENT_GROUPS: { label: string; keys: SegmentKey[]; color: string }[] = [
  { label: '조리 대기·조리·포장', keys: ['kitchenWait', 'cook', 'pack'], color: '#2a78d6' },
  { label: '도크·패드까지', keys: ['carryWait', 'carry', 'droneWait', 'load'], color: '#eb6834' },
  { label: '비행', keys: ['flight'], color: '#1baf7a' },
  { label: '스테이션 대기', keys: ['stationWait'], color: '#eda100' },
  { label: '문 앞까지', keys: ['lastMile'], color: '#e87ba4' },
];

export function segmentSec(o: Order, key: SegmentKey): number | null {
  const seg = ORDER_SEGMENTS.find((s) => s.key === key)!;
  const a = o.t[seg.from];
  const b = o.t[seg.to];
  return a !== undefined && b !== undefined ? b - a : null;
}

export function percentile(sorted: readonly number[], p: number): number | null {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

export interface DashboardStats {
  delivered: number;
  droneDelivered: number;
  riderDelivered: number;
  failed: number;
  inProgress: number;
  /** 드론·라이더로 배정된 주문 수 (완료·진행 포함) */
  droneAssigned: number;
  riderAssigned: number;
  /** 주문 → 문 앞 (완료 전체) */
  avgTotalSec: number | null;
  p50Sec: number | null;
  p90Sec: number | null;
  maxSec: number | null;
  droneAvgSec: number | null;
  riderAvgSec: number | null;
  /** 완료 건수 / 경과 시간 */
  perHour: number | null;
  /** 드론 완료 주문의 구간별 평균 (s) */
  segAvg: Partial<Record<SegmentKey, number>>;
  /** 드론 완료 주문의 문 앞 배송 방식별: 건수, 주문 → 문 앞 평균, 착륙(투입) → 문 앞 평균 (s) */
  byDropoff: Record<'STATION' | 'BALCONY', { n: number; avgSec: number | null; lastSec: number | null }>;
  /** 배달앱 주문의 약속 시간 지키기: 끝난 주문 중 정시, 늦음, 앱별 */
  sla: { done: number; onTime: number; late: number; byApp: Record<string, { done: number; onTime: number }> };
  /** 드론 완료 주문의 배송 시간 분포: 5분 단위 칸 */
  histogram: { fromMin: number; count: number }[];
}

export const HIST_BIN_MIN = 5;

export function computeDashboard(orders: readonly Order[], nowSec: number): DashboardStats {
  let delivered = 0;
  let droneDelivered = 0;
  let riderDelivered = 0;
  let failed = 0;
  let droneAssigned = 0;
  let riderAssigned = 0;
  const totals: number[] = [];
  let droneSum = 0;
  const drop = { STATION: { n: 0, sum: 0, last: 0 }, BALCONY: { n: 0, sum: 0, last: 0 } };
  let riderSum = 0;
  const segSum: Partial<Record<SegmentKey, number>> = {};
  const segN: Partial<Record<SegmentKey, number>> = {};
  const droneTotals: number[] = [];
  for (const o of orders) {
    if (o.mode === 'RIDER') riderAssigned++;
    else if (o.droneId !== null || o.t.takeoff !== undefined) droneAssigned++;
    if (o.status === 'FAILED') failed++;
    if (o.status !== 'DELIVERED' || o.t.delivered === undefined) continue;
    delivered++;
    const total = o.t.delivered - o.t.created;
    totals.push(total);
    if (o.mode === 'RIDER') {
      riderDelivered++;
      riderSum += total;
      continue;
    }
    droneDelivered++;
    droneSum += total;
    droneTotals.push(total);
    const dk = o.dropoff === 'BALCONY' ? 'BALCONY' : 'STATION';
    drop[dk].n++;
    drop[dk].sum += total;
    if (o.t.landed !== undefined) drop[dk].last += o.t.delivered! - o.t.landed;
    for (const seg of ORDER_SEGMENTS) {
      const v = segmentSec(o, seg.key);
      if (v === null) continue;
      segSum[seg.key] = (segSum[seg.key] ?? 0) + v;
      segN[seg.key] = (segN[seg.key] ?? 0) + 1;
    }
  }
  const sla: DashboardStats['sla'] = { done: 0, onTime: 0, late: 0, byApp: {} };
  for (const o of orders) {
    if (!o.platform || o.t.delivered === undefined) continue;
    const ok = o.t.delivered <= o.platform.promisedAt;
    sla.done++;
    if (ok) sla.onTime++;
    else sla.late++;
    const a = (sla.byApp[o.platform.app] ??= { done: 0, onTime: 0 });
    a.done++;
    if (ok) a.onTime++;
  }
  totals.sort((a, b) => a - b);
  const byDropoff = Object.fromEntries(
    (['STATION', 'BALCONY'] as const).map((k) => [k, { n: drop[k].n, avgSec: drop[k].n ? drop[k].sum / drop[k].n : null, lastSec: drop[k].n ? drop[k].last / drop[k].n : null }]),
  ) as DashboardStats['byDropoff'];
  const segAvg: Partial<Record<SegmentKey, number>> = {};
  for (const k of Object.keys(segSum) as SegmentKey[]) segAvg[k] = segSum[k]! / segN[k]!;
  const histogram: { fromMin: number; count: number }[] = [];
  if (droneTotals.length) {
    const maxBin = Math.floor(Math.max(...droneTotals) / 60 / HIST_BIN_MIN);
    for (let i = 0; i <= maxBin; i++) histogram.push({ fromMin: i * HIST_BIN_MIN, count: 0 });
    for (const t of droneTotals) histogram[Math.floor(t / 60 / HIST_BIN_MIN)].count++;
  }
  return {
    delivered,
    droneDelivered,
    riderDelivered,
    failed,
    inProgress: orders.length - delivered - failed,
    droneAssigned,
    riderAssigned,
    avgTotalSec: delivered ? totals.reduce((a, b) => a + b, 0) / delivered : null,
    p50Sec: percentile(totals, 0.5),
    p90Sec: percentile(totals, 0.9),
    maxSec: totals.length ? totals[totals.length - 1] : null,
    droneAvgSec: droneDelivered ? droneSum / droneDelivered : null,
    riderAvgSec: riderDelivered ? riderSum / riderDelivered : null,
    perHour: nowSec >= 60 ? delivered / (nowSec / 3600) : null,
    segAvg,
    byDropoff,
    sla,
    histogram,
  };
}

// ── CSV ──

const STATUS_KO: Record<string, string> = {
  KITCHEN_QUEUE: '주방 대기',
  COOKING: '조리 중',
  PACKING: '포장',
  READY: '운반 대기',
  TO_DOCK: '도크로 운반',
  WAITING_DRONE: '드론 대기',
  LOADING: '적재',
  IN_FLIGHT: '비행',
  AT_STATION: '스테이션 대기',
  LAST_MILE: '문 앞으로',
  DELIVERED: '완료',
  RIDER_ASSIGNED: '라이더 배송 중',
  FAILED: '실패',
};

const TIME_COLUMNS = [
  ['created', '주문'],
  ['cookStart', '조리 시작'],
  ['cookDone', '조리 끝'],
  ['packDone', '포장 끝'],
  ['pickedUp', '운반 출발'],
  ['atDock', '도크 도착'],
  ['assigned', '배정'],
  ['loadStart', '적재 시작'],
  ['takeoff', '이륙'],
  ['landed', '스테이션 착륙'],
  ['courierPickup', '배송원 출발'],
  ['delivered', '문 앞 인계'],
] as const;

function cell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(1)) : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 주문별 한 줄: 기본 정보 + 시각(초) + 구간 시간(초) + 총 시간. 엑셀에서 한글이 깨지지 않게 BOM 을 붙인다 */
export function ordersToCsv(orders: readonly Order[], map: MapData): string {
  const name = (list: readonly { id: string; name?: string }[], id: string) => list.find((x) => x.id === id)?.name ?? id;
  const header = [
    '주문',
    '가게',
    '스테이션',
    '목적 동',
    '방식',
    '상태',
    '드론',
    '공유 드론',
    '문 앞 방식',
    ...TIME_COLUMNS.map(([, ko]) => `${ko} 시각(s)`),
    ...ORDER_SEGMENTS.map((s) => `${s.label}(s)`),
    '총 배송 시간(s)',
  ];
  const rows = orders.map((o) => {
    const t = o.t as Record<string, number | undefined>;
    return [
      o.id,
      name(map.stores, o.storeId),
      name(map.stations, o.stationId),
      name(map.buildings, o.destBuildingId),
      o.mode === 'RIDER' ? '라이더' : '드론',
      STATUS_KO[o.status] ?? o.status,
      o.droneId ?? '',
      o.sharedDrone ? '예' : '',
      o.mode === 'RIDER' ? '' : o.dropoff === 'BALCONY' ? `발코니 ${o.balcony?.floor ?? ''}층` : '스테이션',
      ...TIME_COLUMNS.map(([k]) => t[k]),
      ...ORDER_SEGMENTS.map((s) => (o.mode === 'RIDER' ? null : segmentSec(o, s.key))),
      o.t.delivered !== undefined ? o.t.delivered - o.t.created : null,
    ]
      .map(cell)
      .join(',');
  });
  return '﻿' + [header.map(cell).join(','), ...rows].join('\r\n') + '\r\n';
}
