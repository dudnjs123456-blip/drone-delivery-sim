/**
 * 라스트 마일: 단지 스테이션 → (걸어서) 목적 동 1층 → 엘리베이터 → 문 앞 인계 → 스테이션 복귀.
 * 스테이션마다 배송원 대기열(FIFO)이 있고, 배송원은 같은 동으로 가는 주문을 묶어 한 번에 나른다.
 * 상태는 엔진이 갖고, 이 파일은 상태 타입과 순수 계산(경로, 소요 시간)만 둔다.
 */
import type { SimConfig } from '../config';
import type { Building, MapData, Station, Vec3 } from '../types';
import { nearestOnPolygon } from './firstMile';

export type CourierPhase = 'IDLE' | 'TO_DOOR' | 'IN_BUILDING' | 'BACK';

export interface CourierState {
  id: string;
  stationId: string;
  phase: CourierPhase;
  orderIds: string[];
  /** 지금 가는(또는 다녀오는) 동 */
  buildingId: string | null;
  /** 가장 높은 인계 층 */
  floor: number;
  startStep: number;
  endStep: number;
  /** IN_BUILDING 중 인계를 마치는 스텝 (이후는 엘리베이터로 내려오는 시간) */
  deliverStep: number;
}

export interface StationQueueState {
  stationId: string;
  /** 착륙해서 배송원을 기다리는 주문 (먼저 온 순서) */
  queue: string[];
}

/** 동 1층 출입구: 스테이션에서 가장 가까운 외벽 지점 */
export function buildingEntrance(building: Building, from: { x: number; y: number }): Vec3 {
  const p = nearestOnPolygon(from.x, from.y, building.footprint);
  return { x: p.x, y: p.y, z: 0 };
}

/** 배송원 걷는 경로 (지상): 스테이션 → 동 출입구 */
export function courierPath(map: MapData, station: Station, buildingId: string): Vec3[] {
  const b = map.buildings.find((x) => x.id === buildingId);
  const start = { x: station.position.x, y: station.position.y, z: 0 };
  if (!b) return [start];
  return [start, buildingEntrance(b, start)];
}

export function pathLength(path: readonly Vec3[]): number {
  let s = 0;
  for (let i = 0; i + 1 < path.length; i++) s += Math.hypot(path[i + 1].x - path[i].x, path[i + 1].y - path[i].y);
  return s;
}

/** 걷는 시간 (s): 직선 거리 × 우회 계수 ÷ 걷는 속도 */
export function walkSec(cfg: SimConfig, path: readonly Vec3[]): number {
  const lm = cfg.lastMile;
  return (pathLength(path) * lm.detourFactor) / lm.walkSpeedMs;
}

export function floorsOf(cfg: SimConfig, b: Building): number {
  return Math.max(1, Math.floor(b.heightM / cfg.lastMile.floorHeightM));
}

/** 엘리베이터로 floor 층까지 오르는 시간 (s), 기다리는 시간 제외 */
export function rideSec(cfg: SimConfig, floor: number): number {
  return ((floor - 1) * cfg.lastMile.floorHeightM) / cfg.lastMile.elevatorSpeedMs;
}

/**
 * 동 안에서 보내는 시간: 엘리베이터 대기 + 최고층까지 상승 + 인계(주문 수만큼) → 인계 완료,
 * 그다음 1층까지 하강. 같은 묶음의 낮은 층 인계는 올라가는 길에 들른다고 보고 따로 더하지 않는다.
 */
export function inBuildingSec(cfg: SimConfig, topFloor: number, orders: number, elevatorWaitSec: number): { deliver: number; total: number } {
  const ride = rideSec(cfg, topFloor);
  const deliver = elevatorWaitSec + ride + orders * cfg.lastMile.handoffSec;
  return { deliver, total: deliver + ride };
}

/**
 * 대기열에서 다음 묶음을 고른다: 맨 앞 주문의 동으로 가는 주문을 batchMax 개까지 (도착 순서 유지).
 * 고른 주문은 대기열에서 빠진다.
 */
export function takeBatch(queue: string[], destOf: (orderId: string) => string, batchMax: number): { buildingId: string; orderIds: string[] } | null {
  if (!queue.length) return null;
  const buildingId = destOf(queue[0]);
  const orderIds: string[] = [];
  for (let i = 0; i < queue.length && orderIds.length < batchMax; ) {
    if (destOf(queue[i]) === buildingId) orderIds.push(...queue.splice(i, 1));
    else i++;
  }
  return { buildingId, orderIds };
}
