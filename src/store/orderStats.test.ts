import { describe, expect, it } from 'vitest';
import { defaultMap } from '@/sim/map/defaultMap';
import type { Order } from '@/sim/types';
import { ORDER_SEGMENTS, SEGMENT_GROUPS, computeDashboard, ordersToCsv, percentile } from './orderStats';

function droneOrder(id: string, created: number, step = 60): Order {
  // 모든 시각을 step 초 간격으로 채운 드론 완료 주문
  const keys = ['created', 'cookStart', 'cookDone', 'packStart', 'packDone', 'pickedUp', 'atDock', 'assigned', 'loadStart', 'takeoff', 'landed', 'courierPickup', 'delivered'] as const;
  const t: Order['t'] = { created };
  keys.forEach((k, i) => (t[k] = created + i * step));
  return { id, storeId: 'store-cafe', stationId: 'station-n', destBuildingId: 'apt-101', weightKg: 1, mode: 'DRONE', status: 'DELIVERED', droneId: 'D01', t };
}

describe('대시보드 집계', () => {
  it('세부 구간은 주문 → 문 앞을 빈틈없이 나누고, 5개 큰 구간은 세부 구간을 한 번씩만 쓴다', () => {
    // 구간이 이어져 있어야 비중 합이 총 시간과 같다
    for (let i = 1; i < ORDER_SEGMENTS.length; i++) expect(ORDER_SEGMENTS[i].from).toBe(ORDER_SEGMENTS[i - 1].to);
    expect(ORDER_SEGMENTS[0].from).toBe('created');
    expect(ORDER_SEGMENTS.at(-1)!.to).toBe('delivered');
    const used = SEGMENT_GROUPS.flatMap((g) => g.keys);
    expect(new Set(used).size).toBe(used.length);
    expect(used.length).toBe(ORDER_SEGMENTS.length);
  });

  it('평균·중앙값·90%·시간당 처리, 드론/라이더 비율, 구간 평균을 낸다', () => {
    const a = droneOrder('a', 0, 60); // 총 12분 (세부 구간 10개, packStart 포함 12칸)
    const b = droneOrder('b', 0, 120); // 총 24분
    const rider: Order = { ...droneOrder('r', 0), mode: 'RIDER', droneId: null, t: { created: 0, assigned: 10, delivered: 900 } };
    const failed: Order = { ...droneOrder('f', 0), status: 'FAILED', t: { created: 0, takeoff: 100 } };
    const waiting: Order = { ...droneOrder('w', 0), status: 'COOKING', droneId: null, t: { created: 0, cookStart: 5 } };
    const d = computeDashboard([a, b, rider, failed, waiting], 3600);
    expect(d.delivered).toBe(3);
    expect(d.droneDelivered).toBe(2);
    expect(d.riderDelivered).toBe(1);
    expect(d.failed).toBe(1);
    expect(d.inProgress).toBe(1);
    expect(d.riderAssigned).toBe(1);
    expect(d.droneAssigned).toBe(3);
    expect(d.perHour).toBeCloseTo(3);
    expect(d.avgTotalSec).toBeCloseTo((720 + 1440 + 900) / 3);
    expect(d.p50Sec).toBe(900);
    expect(d.droneAvgSec).toBeCloseTo(1080);
    // 라이더 주문은 드론 구간 평균에 섞이지 않는다
    expect(d.segAvg.flight).toBeCloseTo((60 + 120) / 2);
    expect(d.segAvg.lastMile).toBeCloseTo((60 + 120) / 2);
    // 5분 칸: 12분 → 10~15칸, 24분 → 20~25칸
    expect(d.histogram.find((h) => h.fromMin === 10)!.count).toBe(1);
    expect(d.histogram.find((h) => h.fromMin === 20)!.count).toBe(1);
    expect(d.histogram.reduce((s, h) => s + h.count, 0)).toBe(2);
  });

  it('주문이 없으면 비어 있다', () => {
    const d = computeDashboard([], 0);
    expect(d.avgTotalSec).toBeNull();
    expect(d.perHour).toBeNull();
    expect(d.histogram).toEqual([]);
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([1, 3], 0.5)).toBe(2);
  });
});

describe('CSV 내보내기', () => {
  it('BOM + 머리글 + 주문당 한 줄, 한글 이름과 구간 시간(초)이 들어간다', () => {
    const csv = ordersToCsv([droneOrder('O0001', 10)], defaultMap);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).trim().split('\r\n');
    expect(lines).toHaveLength(2);
    const head = lines[0].split(',');
    const row = lines[1].split(',');
    expect(row).toHaveLength(head.length);
    const col = (name: string) => row[head.indexOf(name)];
    expect(col('주문')).toBe('O0001');
    expect(col('가게')).toBe(defaultMap.stores.find((s) => s.id === 'store-cafe')!.name);
    expect(col('방식')).toBe('드론');
    expect(col('상태')).toBe('완료');
    expect(col('비행(s)')).toBe('60');
    expect(col('문 앞까지(s)')).toBe('60');
    expect(col('총 배송 시간(s)')).toBe(String(12 * 60));
  });

  it('쉼표·따옴표가 든 값은 따옴표로 감싼다', () => {
    const map = { ...defaultMap, stores: defaultMap.stores.map((s) => (s.id === 'store-cafe' ? { ...s, name: '카페 "별", 1호점' } : s)) };
    const csv = ordersToCsv([droneOrder('O1', 0)], map);
    expect(csv).toContain('"카페 ""별"", 1호점"');
  });
});
