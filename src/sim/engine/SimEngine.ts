/**
 * 시뮬레이션 엔진 인터페이스.
 * 1차는 자체 단순 물리 엔진(LocalSimEngine)으로 구현하고,
 * 나중에 PX4 SITL + Gazebo 브리지로 교체할 수 있도록 렌더링은 이 인터페이스만 사용한다.
 */
import type { SimConfig } from '../config';
import type { HazardLogEntry, HazardSettings, HazardSpec, HazardState, ResponsePolicies, SafetyStats } from '../hazards/types';
import type { KitchenState, RunnerState } from '../orders/firstMile';
import type { CourierState, StationQueueState } from '../orders/lastMile';
import type { Incident } from '../safety/incidents';
import type { WeatherSnapshot, WeatherState } from '../wind/weather';
import type { Drone, FleetMode, FlightPhase, MapData, Order, WindState } from '../types';

export type SimCommand =
  /** 시험 비행: 도크에서 스테이션까지 갔다가 복귀 (M2). droneId 가 없으면 대기 중인 첫 드론 */
  | { type: 'FLY_MISSION'; fromDockId: string; toStationId: string; droneId?: string; payloadKg?: number }
  /** householdId 를 주면 그 집으로 (도크가 있으면 발코니, 없으면 스테이션 + 배송원이 그 층까지) */
  | { type: 'CREATE_ORDER'; storeId?: string; destBuildingId?: string; householdId?: string }
  | { type: 'SET_PEAK_MODE'; ordersPerMin: number | null }
  /** 날씨 바꾸기 (rampSec 동안 서서히) */
  | { type: 'SET_WEATHER'; weather: Partial<WeatherState>; rampSec?: number }
  /** 날씨 자동 변화 (바람이 조금씩 바뀐다) */
  | { type: 'SET_WEATHER_AUTO'; on: boolean }
  /** 예보: at(절대 시각)에 그 날씨로 바뀐다 */
  | { type: 'SCHEDULE_WEATHER'; at: number; weather: WeatherState; label: string }
  | { type: 'CANCEL_WEATHER'; id: string }
  /** 시간-공간 예약 테이블 사용 여부 (끄면 충돌 회피 없이 바로 출발 — 비교용) */
  | { type: 'SET_RESERVATIONS'; enabled: boolean }
  /** 돌발 상황 주입. atSec(절대 시뮬레이션 시각)이 없으면 즉시 */
  | { type: 'INJECT_HAZARD'; spec: HazardSpec; atSec?: number }
  /** 예약된 돌발 상황은 취소, 진행 중이면 종료 */
  | { type: 'CANCEL_HAZARD'; hazardId: string }
  | { type: 'SET_POLICIES'; policies: Partial<ResponsePolicies> }
  | { type: 'SET_HAZARD_SETTINGS'; settings: Partial<HazardSettings> }
  /** 조리·포장·운반 시간 배율 (1 = 실제, 0 = 즉시) */
  | { type: 'SET_FIRST_MILE_SCALE'; scale: number }
  /** 드론 운영 방식을 바꾸고 처음부터 다시 시작 */
  | { type: 'SET_FLEET_MODE'; mode: FleetMode }
  /** 발코니 도크 보급률 0~1 (앞으로 들어오는 주문부터) */
  | { type: 'SET_BALCONY_SHARE'; share: number }
  /** 배달앱 연동 주문 자동 유입: 피크 때 분당 건수, 화면 시계의 시작 시각 (시간대별 수요 곡선) */
  | { type: 'SET_PLATFORM_FEED'; on: boolean; peakPerMin?: number; startHour?: number }
  /** 운용 드론 수 (처음부터 다시 시작) */
  | { type: 'SET_FLEET_SIZE'; size: number }
  /** 관제 지시: 그 자리 정지·재개·즉시 복귀·정비 입고·입고 해제 */
  | { type: 'DRONE_COMMAND'; droneId: string; action: 'HOLD' | 'RESUME' | 'RTH' | 'GROUND' | 'UNGROUND' }
  /** 관제 지시: 우선 배송, 라이더로 넘기기 */
  | { type: 'ORDER_COMMAND'; orderId: string; action: 'PRIORITY' | 'TO_RIDER' }
  /** 관제: 전체 운항 중지 (새 출발 없음, 오래 기다린 주문은 라이더로) */
  | { type: 'SET_OPS_SUSPEND'; on: boolean };

export type DispatchResult =
  | { ok: true; droneId?: string; orderId?: string; hazardId?: string; forecastId?: string }
  | { ok: false; reason: string };

/** 드론 스루 공유 드론 지원 통계 */
export interface FleetStats {
  /** 가게로 보낸 지원 비행 */
  loansStarted: number;
  /** 가게에 도착한 지원 */
  loansDone: number;
  /** 소속 도크로 돌아온 지원 드론 */
  returnsDone: number;
  /** 공유(지원) 드론이 배정된 주문 */
  sharedOrders: number;
}

export interface TrafficStats {
  reservationsEnabled: boolean;
  /** 현재 최소 이격 거리를 어기고 있는 드론 쌍 수 */
  activeViolations: number;
  /** 누적 위반 발생 횟수 (쌍이 새로 가까워질 때마다 1) */
  violationEvents: number;
  /** 예약된 (시간 칸, 셀) 수 */
  reservedCells: number;
  missionsScheduled: number;
  /** 충돌 회피로 늘어난 평균 출발 지연 (s) */
  avgTrafficDelaySec: number;
  /** 기본 순항 고도가 아닌 고도로 배정된 비율 */
  altitudeShiftRatio: number;
  /** 드론 배정을 기다리는 주문 수 */
  queuedOrders: number;
  /** 비행 중 근접 회피로 잠깐 멈춘 횟수 */
  tacticalHolds: number;
  /** 바람 속 지상 대기로 출발을 미룬 임무 수 */
  groundHolds: number;
}

export interface PhaseChange {
  t: number;
  droneId: string;
  from: FlightPhase;
  to: FlightPhase;
}

export type SimEvent =
  | ({ type: 'PHASE_CHANGED' } & PhaseChange)
  | { type: 'ORDER_DELIVERED'; orderId: string }
  | { type: 'SEPARATION_VIOLATION'; droneIds: [string, string]; distM: number; t: number }
  | { type: 'FLIGHT_SUSPENDED'; reason: 'MEAN_WIND' | 'GUST' };

/**
 * 엔진 내부 상태를 읽기 전용으로 노출한다 (매 프레임 복사하지 않기 위해 참조를 그대로 돌려준다).
 * 소비자는 값을 수정하면 안 되고, 보관하려면 복사해야 한다.
 */
export interface SimSnapshot {
  time: number;
  drones: readonly Drone[];
  orders: readonly Order[];
  wind: WindState;
  activeAlerts: readonly SimEvent[];
  /** 최근 비행 단계 전환 기록 (오래된 것부터) */
  phaseLog: readonly PhaseChange[];
  traffic: TrafficStats;
  /** 피크 모드 주문 수 (건/분), 꺼져 있으면 null */
  peakOrdersPerMin: number | null;
  hazards: readonly HazardState[];
  hazardLog: readonly HazardLogEntry[];
  safety: SafetyStats;
  policies: ResponsePolicies;
  hazardSettings: HazardSettings;
  /** 가게 주방 상태 (퍼스트 마일) */
  kitchens: readonly KitchenState[];
  /** 가게 → 도크 운반 직원 */
  runners: readonly RunnerState[];
  /** 스테이션 → 문 앞 단지 배송원 */
  couriers: readonly CourierState[];
  /** 스테이션별 배송원 대기열 */
  stationQueues: readonly StationQueueState[];
  firstMileScale: number;
  fleetMode: FleetMode;
  fleet: FleetStats;
  /** 발코니 도크: 보급률, 바람 때문에 스테이션으로 돌린 주문 수 */
  balcony: { share: number; fallbacks: number; unreachable: number };
  /** 사고·위반 기록 (원인 분류 포함) */
  incidents: readonly Incident[];
  /** 배달앱 연동: 켜짐, 피크 분당 건수, 시작 시각, 지금 유입률(분당), 받은 주문 수 */
  platform: { on: boolean; peakPerMin: number; startHour: number; ratePerMin: number; received: number };
  /** 관제에서 전체 운항 중지 */
  opsSuspended: boolean;
  /** 운용 드론 수 */
  fleetSize: number;
  weather: WeatherSnapshot;
  riders: RiderStats;
}

/** 라이더 (운항 중단·경로 없음 등으로 넘긴 주문) */
export interface RiderStats {
  /** 라이더 수, null = 무제한 */
  total: number | null;
  /** 배송 중 */
  busy: number;
  /** 라이더를 기다리는 주문 */
  queued: number;
  /** 지금까지 넘긴 주문 */
  orders: number;
  /** 누적 배달비 (원) */
  costWon: number;
  /** 줄에서 기다린 시간 합 (s, 배정된 주문) */
  waitSecSum: number;
  maxQueued: number;
}

export interface SimEngine {
  load(map: MapData, config: SimConfig, seed: number): void;
  /** 고정 dt 만큼 진행. PX4 엔진이라면 lockstep 으로 구현한다 */
  step(dt: number): void;
  getSnapshot(): SimSnapshot;
  dispatch(cmd: SimCommand): DispatchResult;
  /** 이벤트 구독. 반환값을 호출하면 구독 해제 */
  subscribe(fn: (e: SimEvent) => void): () => void;
  reset(): void;
}
