/**
 * 자체 단순 물리 엔진 (다중 드론 + 돌발 상황).
 *
 * 비행 단계: IDLE ─(배정·출발 시각)→ TAKEOFF → CRUISE → DESCEND → LANDED ─(하역)→ RETURN → IDLE
 *            돌발 상황: 어느 비행 단계에서든 HOLD(공중 대기) 로 들어갔다가 재개·복귀할 수 있고,
 *            추락·비상착륙하면 FAILED(회수 전까지 운용 불가).
 *
 * 배정(dispatch)
 * - 1초(예약 시간 칸)마다 대기 주문을 FIFO 로 처리한다. 가게의 도크에 있는 대기 드론 중 배터리가 많은 순.
 * - 후보 (출발 지연 × 방향별 고도 × 도크 패드 × 스테이션 패드) 마다 왕복 궤적을 stepMission 으로 예측하고,
 *   예약 테이블·패드 점유와 겹치지 않는 첫 후보를 확정한다.
 * - 돌발 상황으로 경로·대기가 바뀌면 남은 궤적을 다시 예측해 예약을 갱신한다 (충돌 확인 없이: 비상 우선).
 *
 * 돌발 상황 인지 경로
 * - UTM 방송(임시 비행금지구역, 스테이션 폐쇄, ADS-B 침입기): 통신이 살아 있는 드론만 즉시 안다.
 * - 기체 센서(미등록 장애물, ADS-B 없는 침입기): 탐지 거리 안에 들어와야 안다. 장애물은 탐지되면 UTM 으로 공유.
 */
import type { RiderStats } from './SimEngine';
import type { SimConfig } from '../config';
import { type MotionLimits, limitsFromConfig, stepAlongPath } from '../flight/kinematics';
import { type MissionLegs, type MissionProgress, isAirborneStage, newProgress, stepMission } from '../flight/mission';
import { type Leg, buildTripLegs, flattenLegs } from '../flight/route';
import {
  insideObstacle,
  insideTfr,
  intruderPosition,
  intruderVelocity,
  obstacleAsBuilding,
  obstacleDistance,
  pathHitsHazard,
  tfrAsZone,
} from '../hazards/geometry';
import {
  type HazardLogEntry,
  type HazardLogSeverity,
  type HazardSettings,
  type HazardSpec,
  type HazardState,
  type ResponsePolicies,
  type SafetyStats,
  defaultPolicies,
  emptySafety,
} from '../hazards/types';
import { activeDocks, dockLaunchPads, dockParking, stationPads, storeDockId } from '../map/pads';
import { type KitchenState, type RunnerState, kitchenProfile } from '../orders/firstMile';
import { type CourierState, type StationQueueState, courierPath, floorsOf, inBuildingSec, takeBatch, walkSec } from '../orders/lastMile';
import { findHousehold, hasDock, householdsOf } from '../orders/households';
import { demandFactor, makePlatformInfo } from '../orders/platform';
import { distanceToPolygon } from '../pathfinding/obstacles';
import { type PlanResult, PathPlanner } from '../pathfinding/planner';
import { type MissionPrediction, predictMission, predictRemaining } from '../traffic/predict';
import { ReservationTable } from '../traffic/reservationTable';
import { findSeparationViolations } from '../traffic/separation';
import {
  type DroneContext,
  type Incident,
  classifyBuildingCrash,
  classifyHazardCrash,
  classifySeparation,
} from '../safety/incidents';
import { pointInPolygon } from '../util/geometry';
import type { BalconyDock, Dock, Drone, DroneRole, FleetMode, FlightPhase, MapData, Order, RouteInfo, Station, Vec3, WindState } from '../types';
import { Rng } from '../util/rng';
import { kmhToMs } from '../util/units';
import {
  CALM,
  type WakeZone,
  type WeatherForecast,
  type WeatherSnapshot,
  type WeatherState,
  type WeatherStats,
  batteryCapacityFactor,
  batteryRateFactor,
  emptyWeatherStats,
  flightStatus,
  lerpWeather,
  meanWindAt,
  sensorFactor,
  shearFactor,
  wakeFactor,
  wakeZones,
} from '../wind/weather';
import { clone } from '../util/vec3';
import type {
  DispatchResult,
  PhaseChange,
  SimCommand,
  SimEngine,
  SimEvent,
  FleetStats,
  SimSnapshot,
  TrafficStats,
} from './SimEngine';

const PHASE_LOG_LIMIT = 2000;
/** 패드를 못 잡았을 때 패드 기둥에서 비켜 기다리는 거리 (m) */
const PAD_WAIT_OFFSET_M = 25;
/** 격납고 ↔ 패드 지상 이동 표시 시간 (s) */
const TAXI_SEC = 6;
/**
 * 근접 회피 시작 거리에 더하는 제동 거리 비율. 1 이면 너무 일찍 멈춰 처리량이 15% 줄고, 0 이면 돌풍 속에서 15m 를 순간 넘는다.
 * 시드 5개 × 풍속 2·4·6m/s 에서 0.3 이 위반 0, 처리량 유지
 */
const BRAKE_FACTOR = 0.3;
/** 이 배터리 아래면 근접 회피에서 양보하지 않는다 */
const LOW_BATTERY_PRIORITY = 0.3;
/** 비행 중 이 배터리 아래면 가장 가까운 곳에 비상착륙한다 */
const LOW_BATTERY_LAND = 0.09;
/** 이번 비행에서 이만큼(s) 넘게 기다린 드론에게 근접 회피에서 길을 준다 (교착 풀기, padApproachGuard) */
const DEADLOCK_WAIT_SEC = 20;
/** 대기 뒤 경로에서 이만큼 벗어나 있으면 경로로 먼저 돌아간다 (m) */
const REJOIN_M = 3;
/** 양보 대기를 상대가 가까이 있다는 이유로 늘릴 수 있는 최대 시간 (s) */
const MAX_TRAFFIC_HOLD_SEC = 30;
/** 비상착륙 패드를 고를 때, 다른 드론이 잡고 있는 패드에 더하는 거리 벌점 (m) */
const EMERGENCY_TAKEN_PENALTY_M = 400;
/** 비상착륙 중 패드가 이만큼 계속 막혀 있으면 다른 패드로 바꾼다 (s) */
const EMERGENCY_PAD_WAIT_SEC = 20;
/** 이륙한 패드를 놓아 주는 높이·거리 (m): 최소 이격 안에서는 다른 드론이 패드를 쓰지 못한다 */
const PAD_CLEAR_M = 15;
/** 같은 옥상의 공용 도크 ↔ 가게 도크 지상 이동 표시 시간 (s) */
const GROUND_MOVE_SEC = 15;
/** 버린 경로를 보여 주는 시간 (s) */
const GHOST_SEC = 20;
const HAZARD_LOG_LIMIT = 300;
/** 예약 테이블에서 지난 칸을 지우는 주기 (s) */
const PRUNE_EVERY_SEC = 30;
/** 침입기가 지도 밖으로 이만큼 벗어나면 사라진 것으로 본다 (m) */
const INTRUDER_EXIT_MARGIN_M = 300;

type HoldReason = 'INTRUDER' | 'OBSTACLE' | 'LINK' | 'STATION' | 'TRAFFIC' | 'OPERATOR';

/** 추락 원인 분석에 쓰는 정보 */
type CrashDetail =
  | { kind: 'BUILDING'; buildingId: string }
  | { kind: 'OBSTACLE' }
  | { kind: 'INTRUDER' }
  | { kind: 'BATTERY' }
  | { kind: 'NO_SITE' }
  | { kind: 'MIDAIR'; other: DroneRuntime; distM: number; skipIncident?: boolean };

const INCIDENT_LIMIT = 300;

interface Hold {
  point: Vec3;
  untilStep: number;
  /** 대기를 처음 시작한 스텝 (연장 상한 계산) */
  startStep: number;
  reason: HoldReason;
  hazardId?: string;
  onEnd: 'RESUME' | 'RTH';
  /** 대기가 끝나면 돌아갈 비행 단계 */
  resumePhase: FlightPhase;
}

interface Mission {
  orderId: string | null;
  /** 착륙 지점: 스테이션 id, 또는 도크 이동(ferryTo)이면 목적 도크 id */
  stationId: string;
  /** 다른 도크로 옮겨 가는 비행이면 목적 도크 (착륙하면 임무가 끝나고 그 도크 소속이 된다) */
  ferryTo: string | null;
  padIndex: number;
  /** 출발·복귀하는 도크 패드 */
  dockPad: Vec3;
  dockPadKey: string;
  legs: MissionLegs;
  progress: MissionProgress;
  outPath: Vec3[];
  outOffsets: number[];
  backPath: Vec3[];
  backOffsets: number[];
  outRoute: RouteInfo;
  backRoute: RouteInfo;
  outAlt: number;
  backAlt: number;
  hold: Hold | null;
  /** 비상착륙 중이면 착륙할 패드 (홈 도크 패드가 아니면 착륙 후 FAILED) */
  emergencyPad: Vec3 | null;
  /** 패드에서 화물 적재를 시작하는 스텝 (= 출발 스텝 - 적재 시간) */
  loadStartStep: number;
  /** 드론 스루 도크: 격납고 칸(적재 창구)에서 싣고, 출발 직전에만 패드로 올라간다 */
  bay: boolean;
  onPad: boolean;
  /** 예약할 때 예측한 위치 (시간 칸마다). trackStartStep 이 null 이면 출발 스텝부터 */
  track: Vec3[];
  trackStartStep: number | null;
  /** 예약한 출발 스텝 (실제 출발이 늦어진 정도를 잰다) */
  plannedDepartStep: number;
  /** 마지막으로 예약을 다시 잡은 이유와 스텝 (다른 드론과 겹치는지 확인하지 않는다) */
  replan: { reason: string; step: number } | null;
  /** 이번 비행에서 대기한 스텝 수, 예약 때 예측한 비행 스텝 수 (배터리 원인 분석) */
  holdSteps: number;
  predictedAirSteps: number;
  /** 이륙한 패드: 충분히 올라가기 전까지 잡고 있는다 (이륙 직후 양보 대기로 패드 위에 멈춰도 다른 드론이 못 들어오게) */
  liftPad: Vec3 | null;
  /** 패드가 비기를 기다리며 떠 있는 지점 */
  padWait: Vec3 | null;
  /** 기다리는 패드 (padKey) */
  padWaitKey?: string | null;
  /** 패드를 기다리기 시작한 시각 (s) */
  padWaitSince?: number | null;
  /** 바람 속 지상 대기로 미룬 시간 (s) */
  groundHeldSec?: number;
  groundHeld?: boolean;
  loading: boolean;
  payloadKg: number;
}

interface DroneRuntime {
  drone: Drone;
  /** 드론마다 다른 난류 (시간 상관 무작위) */
  turb: Vec3;
  /** 이번 스텝에 받은 바람 */
  lastWind: Vec3;
  windAt: (p: Vec3) => Vec3;
  /** 홈 도크 격납고 칸 (대기 위치) */
  slot: Vec3;
  mission: Mission | null;
  linkLostUntilStep: number | null;
  /** 할 일 없이 대기를 시작한 스텝 (지원 드론 복귀 판단) */
  idleSinceStep: number;
  /** 다른 패드에 비상착륙해 회수를 기다리는 중이면 회수되는 시각 (s) */
  recoverAt: number | null;
}

interface Candidate {
  legs: Omit<MissionLegs, 'departStep'>;
  pred: MissionPrediction;
  outPath: Vec3[];
  outOffsets: number[];
  backPath: Vec3[];
  backOffsets: number[];
  outRoute: RouteInfo;
  backRoute: RouteInfo;
  outAlt: number;
  backAlt: number;
  padIndex: number;
  dockPadIndex: number;
  dockPad: Vec3;
  /** 경로 위 최대 예상 돌풍 (m/s), 바람 서명별 캐시 */
  maxGust?: { sig: string; ms: number };
  /** 순항 구간에서 드론보다 높은 건물까지 최소 수평 거리 (m), 바람과 무관해 한 번만 잰다 */
  sideClearM?: number;
}

type ScheduleResult = { ok: true } | { ok: false; reason: 'battery' | 'traffic' | 'route' | 'weather'; detail: string };

const AIRBORNE: ReadonlySet<FlightPhase> = new Set(['TAKEOFF', 'CRUISE', 'DESCEND', 'RETURN', 'HOLD']);

const holdLabel: Record<HoldReason, string> = {
  INTRUDER: '대기: 침입기 회피',
  OBSTACLE: '대기: 장애물 탐지',
  LINK: '대기: 통신두절',
  STATION: '대기: 스테이션 폐쇄',
  TRAFFIC: '대기: 근접 드론 양보',
  OPERATOR: '대기: 관제 지시',
};

export class LocalSimEngine implements SimEngine {
  private map!: MapData;
  private config!: SimConfig;
  private seed = 0;
  private dt = 0.05;
  private limits!: MotionLimits;
  /** 돌발 장애물이 없을 때의 계획기 (격자 생성이 비싸서 재사용) */
  private basePlanner!: PathPlanner;
  private planner!: PathPlanner;
  private plannerKey: { map: MapData; config: SimConfig } | null = null;
  private routeCache = new Map<string, PlanResult>();
  /** (도크 패드, 스테이션 패드, 고도) → 왕복 궤적 예측. 결정적이라 재사용한다 */
  private candidateCache = new Map<string, Candidate | null>();

  private stepCount = 0;
  private stepsPerSlot = 20;
  private rng = new Rng(1);
  /** 라스트 마일 전용 난수 (층·엘리베이터 대기). 비행·날씨 난수 순서를 바꾸지 않도록 따로 둔다 */
  private lmRng = new Rng(1);
  private runtimes: DroneRuntime[] = [];
  private byId = new Map<string, DroneRuntime>();
  private docks = new Map<string, Dock>();
  private stations = new Map<string, Station>();
  private pads = new Map<string, Vec3[]>();
  private dockPads = new Map<string, Vec3[]>();
  /** 패드 키 → 점유 구간 [from, to] (스텝) */
  private padBusy = new Map<string, { from: number; to: number; owner: string }[]>();
  private table!: ReservationTable;
  private useReservations = true;

  private drones: Drone[] = [];
  private orders: Order[] = [];
  private ordersById = new Map<string, Order>();
  private queue: string[] = [];
  /** 주문별 다음 배정 시도 스텝 (혼잡으로 실패한 경우) */
  private retryAt = new Map<string, number>();
  private orderSeq = 0;
  private peak: { perMin: number; nextStep: number } | null = null;

  private wind: WindState = { fromDirRad: 0, meanSpeed: 0, gustSpeed: 0 };
  private phaseLog: PhaseChange[] = [];
  private activePairs = new Map<string, SimEvent>();
  private alerts: SimEvent[] = [];
  private violationEvents = 0;
  private missionsScheduled = 0;
  private tacticalHolds = 0;
  /** 바람 속 지상 대기로 출발을 미룬 임무 수 */
  private groundHolds = 0;
  private trafficDelaySumSec = 0;
  private altitudeShifted = 0;

  // 돌발 상황
  private hazards: HazardState[] = [];
  private hazardSeq = 0;
  private hazardLog: HazardLogEntry[] = [];
  private safety: SafetyStats = emptySafety();
  private policies: ResponsePolicies = { ...defaultPolicies };
  private hazardSettings!: HazardSettings;
  private tfrInside = new Set<string>();
  private nearMissActive = new Set<string>();
  /** stationId → 폐쇄 hazardId */
  private closedStations = new Map<string, string>();

  // 퍼스트 마일
  private kitchens: KitchenState[] = [];
  private kitchenByStore = new Map<string, KitchenState>();
  private runners: RunnerState[] = [];
  private couriers: CourierState[] = [];
  private stationQueues: StationQueueState[] = [];
  private stationQueueById = new Map<string, StationQueueState>();
  private firstMileScale: number | undefined;
  /** 드론 운영 방식 (초기화해도 유지) */
  private fleetMode: FleetMode | undefined;
  private fleetStats: FleetStats = emptyFleetStats();
  /** 발코니 도크 보급률 (초기화해도 유지) */
  private balconyShare: number | undefined;
  /** 발코니 배송 주문의 착륙 지점: `bal:주문id` → 도크 */
  private balconyTargets = new Map<string, BalconyDock>();
  /** 발코니 도크 추첨용 (다른 무작위 흐름에 영향을 주지 않게 따로) */
  private bRng = new Rng(1);
  private balconyFallbacks = 0;
  /** 발코니 진입점까지 경로가 없어 스테이션으로 돌린 주문 수 */
  private balconyUnreachable = 0;
  /** 주문별로 목적지 경로가 처음 없었던 시각 (경로가 생기면 지운다) */
  private noRouteSince = new Map<string, number>();
  /** 주문별로 바람(기체 한계) 때문에 처음 못 띄운 시각 */
  private weatherWaitSince = new Map<string, number>();
  /** 배달앱 연동 주문 유입 (설정은 초기화해도 유지) */
  private feed = { on: false, peakPerMin: 5, startHour: 12, nextStep: 0, received: 0 };
  private feedRng = new Rng(1);
  private opsSuspended = false;
  /** 운용 드론 수 (초기화해도 유지, 없으면 설정값) */
  private fleetSize: number | undefined;
  /** 사고·위반 기록 */
  private incidents: Incident[] = [];
  private incidentSeq = 0;
  /** 이어지는 이격 위반 쌍 → 기록 */
  private pairIncident = new Map<string, Incident>();
  /** 장애물을 처음 발견한 거리 (hazardId → m) */
  private discoveredAt = new Map<string, number>();

  // 날씨·바람 (사용자가 정한 날씨는 초기화해도 유지한다)
  private weather: WeatherState | undefined;
  private weatherFrom: WeatherState = { ...CALM };
  private weatherTarget: WeatherState | undefined;
  private rampStart = 0;
  private rampEnd = 0;
  private weatherAuto = false;
  private nextAutoStep = 0;
  private gustOU = 0;
  private gustEvent = 0;
  private gustCoef = 0;
  private gust10 = 0;
  private gustWindow: number[] = [];
  private zones: WakeZone[] = [];
  private zonesDir = NaN;
  private flight: WeatherSnapshot['status'] = { level: 'OK', reason: null };
  private forecasts: WeatherForecast[] = [];
  private forecastSeq = 0;
  private wstats: WeatherStats = emptyWeatherStats();
  private riderJobs: { orderId: string; doneStep: number; riderIdx: number; pickupStep: number }[] = [];
  /** 라이더 수가 정해졌을 때: 위치와 배송 중 여부 */
  private riderPool: { x: number; y: number; busy: boolean }[] = [];
  private riderQueue: string[] = [];
  private riderStats: RiderStats = { total: null, busy: 0, queued: 0, orders: 0, costWon: 0, waitSecSum: 0, maxQueued: 0 };
  private windSig = '';

  /** 패드 위치 키 → 사용 중인 드론 */
  private padLock = new Map<string, string>();

  private listeners = new Set<(e: SimEvent) => void>();
  private snapshot!: SimSnapshot;

  load(map: MapData, config: SimConfig, seed: number): void {
    this.map = map;
    this.config = config;
    this.seed = seed;
    this.dt = config.time.fixedDtSec;
    this.limits = limitsFromConfig(config);
    if (!this.plannerKey || this.plannerKey.map !== map || this.plannerKey.config !== config) {
      this.basePlanner = new PathPlanner(map, config);
      this.plannerKey = { map, config };
    }
    this.planner = this.basePlanner;
    this.routeCache.clear();
    this.candidateCache.clear();
    this.stepsPerSlot = Math.round(config.traffic.slotSec / this.dt);
    this.fleetMode ??= config.fleet.mode;
    const mode = this.fleetMode;
    const docks = activeDocks(map, mode);
    this.docks = new Map(docks.map((d) => [d.id, d]));
    this.stations = new Map(map.stations.map((s) => [s.id, s]));
    this.pads = new Map(map.stations.map((s) => [s.id, stationPads(s)]));
    this.dockPads = new Map(docks.map((d) => [d.id, dockLaunchPads(map, d, mode)]));
    // 도크 사이 이동(공유 드론 지원·복귀)은 도크 패드를 착륙 지점으로 쓰므로 스테이션처럼 등록한다
    for (const d of docks) {
      const pads = this.dockPads.get(d.id)!;
      this.stations.set(d.id, { id: d.id, name: d.name, position: d.position, pads: pads.length, couriers: 0, servesBuildingIds: [] });
      this.pads.set(d.id, pads);
    }
    this.fleetStats = emptyFleetStats();
    this.padBusy.clear();
    this.padLock.clear();
    const { minX, minY, maxX, maxY } = map.bounds;
    this.table = new ReservationTable({ minX, minY, maxX, maxY, maxZ: config.altitude.maxM + 20 }, config.traffic.minSeparationM);
    this.useReservations = config.traffic.useReservations;

    this.stepCount = 0;
    this.rng = new Rng(seed);
    this.lmRng = new Rng(seed * 7919 + 17);
    this.bRng = new Rng(seed * 104729 + 31);
    this.balconyShare ??= config.lastMile.balcony.share;
    this.balconyTargets.clear();
    this.balconyFallbacks = 0;
    this.balconyUnreachable = 0;
    this.noRouteSince.clear();
    this.weatherWaitSince.clear();
    this.incidents = [];
    this.incidentSeq = 0;
    this.feedRng = new Rng(seed * 6007 + 3);
    this.feed.received = 0;
    this.feed.nextStep = 0;
    this.opsSuspended = false;
    this.pairIncident.clear();
    this.discoveredAt.clear();
    this.orders = [];
    this.ordersById.clear();
    this.queue = [];
    this.retryAt.clear();
    this.orderSeq = 0;
    this.peak = null;
    this.phaseLog = [];
    this.activePairs.clear();
    this.alerts = [];
    this.violationEvents = 0;
    this.missionsScheduled = 0;
    this.tacticalHolds = 0;
    this.groundHolds = 0;
    this.trafficDelaySumSec = 0;
    this.altitudeShifted = 0;
    this.wind = { fromDirRad: 0, meanSpeed: 0, gustSpeed: 0 };
    this.weather ??= { ...CALM };
    this.weatherTarget ??= { ...this.weather };
    this.weatherFrom = { ...this.weather };
    this.rampStart = this.rampEnd = 0;
    this.nextAutoStep = 0;
    this.gustOU = this.gustEvent = this.gustCoef = this.gust10 = 0;
    this.gustWindow = [];
    this.zonesDir = NaN;
    this.flight = { level: 'OK', reason: null };
    this.forecasts = [];
    this.wstats = emptyWeatherStats();
    this.riderJobs = [];
    this.riderQueue = [];
    {
      const n = this.config.rider.count;
      const st = this.map.stores;
      // 처음에는 가게들 앞에 고르게 대기
      this.riderPool = n == null ? [] : Array.from({ length: Math.max(0, n) }, (_, i) => ({ x: st[i % st.length].position.x, y: st[i % st.length].position.y, busy: false }));
      this.riderStats = { total: n, busy: 0, queued: 0, orders: 0, costWon: 0, waitSecSum: 0, maxQueued: 0 };
    }
    this.windSig = '';

    this.hazards = [];
    this.hazardSeq = 0;
    this.hazardLog = [];
    this.safety = emptySafety();
    this.tfrInside.clear();
    this.nearMissActive.clear();
    this.closedStations.clear();
    const hz = config.hazards;
    this.hazardSettings ??= {
      sensorRangeM: hz.sensorRangeM,
      adsbAlertRangeM: hz.adsbAlertRangeM,
      intruderClearRangeM: hz.intruderClearRangeM,
      linkLossHoldSec: hz.linkLossHoldSec,
    };

    this.firstMileScale ??= config.kitchen.timeScale;
    this.kitchens = map.stores.map((st) => ({ storeId: st.id, dockId: storeDockId(map, st.id, mode), queue: [], cooking: [], packQueue: [], packing: [], ready: [] }));
    this.kitchenByStore = new Map(this.kitchens.map((k) => [k.storeId, k]));
    this.runners = [];
    for (const st of map.stores) {
      const dockId = storeDockId(map, st.id, mode);
      if (dockId !== st.dockId) {
        // 드론 스루: 직원 대신 포장대 해치의 덤웨이터가 옥상 패드 선반까지 올린다
        this.runners.push({ id: `${st.id}#lift`, kind: 'LIFT', storeId: st.id, dockId, phase: 'IDLE', orderIds: [], startStep: 0, endStep: 0 });
        continue;
      }
      const n = kitchenProfile(config, st.id).runners;
      for (let i = 0; i < n; i++) {
        this.runners.push({ id: `${st.id}#${i + 1}`, kind: 'WALK', storeId: st.id, dockId, phase: 'IDLE', orderIds: [], startStep: 0, endStep: 0 });
      }
    }

    this.stationQueues = map.stations.map((st) => ({ stationId: st.id, queue: [] }));
    this.stationQueueById = new Map(this.stationQueues.map((q) => [q.stationId, q]));
    this.couriers = [];
    for (const st of map.stations) {
      for (let i = 0; i < st.couriers; i++) {
        this.couriers.push({ id: `${st.id}#${i + 1}`, stationId: st.id, phase: 'IDLE', orderIds: [], buildingId: null, floor: 1, startStep: 0, endStep: 0, deliverStep: 0 });
      }
    }

    const hubs = docks.filter((d) => d.kind !== 'THRU');
    if (hubs.length === 0) throw new Error('도크가 없는 지도에서는 드론을 배치할 수 없습니다');
    const slotsByDock = new Map(docks.map((d) => [d.id, dockParking(map, d)]));
    const used = new Map<string, number>();
    this.runtimes = [];
    // 배치: HUB 는 공용 도크에 돌아가며, 드론 스루는 가게 전속을 먼저, 그다음 공유 드론을 공용 도크에
    const plan: { dock: Dock; role: DroneRole; storeId: string | null }[] = [];
    // 운용 대수: HUB 는 그대로, 드론 스루는 가게 전속 기본 대수를 채우고 나머지를 공유(THRU_SHARED) 또는 가게에 돌아가며(THRU)
    const perStore = map.stores.map((st) => config.fleet.perStore[st.id] ?? config.fleet.perStoreDefault);
    const baseSize = mode === 'HUB' ? config.fleet.droneCount : perStore.reduce((a, b) => a + b, 0) + (mode === 'THRU_SHARED' ? config.fleet.sharedCount : 0);
    const size = Math.max(1, Math.round(this.fleetSize ?? baseSize));
    if (mode === 'HUB') {
      for (let i = 0; i < size; i++) plan.push({ dock: hubs[i % hubs.length], role: 'HUB', storeId: null });
    } else {
      const counts = [...perStore];
      let total = counts.reduce((a, b) => a + b, 0);
      // 대수가 적으면 많은 가게부터 줄이고, THRU 에서 많으면 가게에 돌아가며 더한다
      for (let k = 0; total > size && k < 1000; k++) {
        const i = counts.indexOf(Math.max(...counts));
        if (counts[i] <= 1) break;
        counts[i]--;
        total--;
      }
      for (let k = 0; mode === 'THRU' && total < size; k++) {
        counts[k % counts.length]++;
        total++;
      }
      map.stores.forEach((st, si) => {
        const dock = this.docks.get(storeDockId(map, st.id, mode))!;
        for (let i = 0; i < counts[si]; i++) plan.push({ dock, role: 'STORE', storeId: st.id });
      });
      if (mode === 'THRU_SHARED') {
        // 공유 드론은 남은 격납고 칸이 많은 공용 도크부터
        const free = new Map(hubs.map((h) => [h.id, (slotsByDock.get(h.id)?.length ?? 0) - plan.filter((p) => p.dock.id === h.id).length]));
        for (let i = 0; i < size - total; i++) {
          const h = [...hubs].sort((x, y) => free.get(y.id)! - free.get(x.id)!)[0];
          free.set(h.id, free.get(h.id)! - 1);
          plan.push({ dock: h, role: 'SHARED', storeId: null });
        }
      }
    }
    for (let i = 0; i < plan.length; i++) {
      const { dock, role, storeId } = plan[i];
      const n = used.get(dock.id) ?? 0;
      const slots = slotsByDock.get(dock.id)!;
      if (n >= slots.length) {
        // 격납고가 모자라면 그 드론은 배치하지 않는다 (운용 대수가 줄어든다)
        this.log('warn', `${dock.name ?? dock.id} 격납고(${slots.length}칸)가 모자라 드론 1대를 배치하지 못했습니다`);
        continue;
      }
      used.set(dock.id, n + 1);
      const slot = slots[n];
      const drone: Drone = {
        id: `D${String(i + 1).padStart(2, '0')}`,
        phase: 'IDLE',
        position: clone(slot),
        velocity: { x: 0, y: 0, z: 0 },
        headingRad: 0,
        battery: 1,
        payloadKg: 0,
        homeDockId: dock.id,
        baseDockId: dock.id,
        role,
        storeId,
        ferryTo: null,
        dropoffLabel: null,
        grounded: false,
        orderId: null,
        path: [],
        pathIndex: 0,
        route: null,
        departAt: null,
        swapUntil: null,
        cruiseAltM: null,
        alert: null,
        linkLostUntil: null,
        taxi: null,
        ghostPath: null,
        ghostUntil: null,
        weather: null,
      };
      const rt: DroneRuntime = {
        drone,
        slot,
        mission: null,
        linkLostUntilStep: null,
        idleSinceStep: 0,
        recoverAt: null,
        turb: { x: 0, y: 0, z: 0 },
        lastWind: { x: 0, y: 0, z: 0 },
        windAt: () => ZERO,
      };
      rt.windAt = (p) => this.windAtDrone(rt, p);
      this.runtimes.push(rt);
    }
    this.byId = new Map(this.runtimes.map((r) => [r.drone.id, r]));
    this.drones = this.runtimes.map((r) => r.drone);
    this.snapshot = {
      time: 0,
      drones: this.drones,
      orders: this.orders,
      wind: this.wind,
      activeAlerts: this.alerts,
      phaseLog: this.phaseLog,
      traffic: this.trafficStats(),
      peakOrdersPerMin: null,
      hazards: this.hazards,
      hazardLog: this.hazardLog,
      safety: this.safety,
      policies: this.policies,
      hazardSettings: this.hazardSettings,
      kitchens: this.kitchens,
      runners: this.runners,
      couriers: this.couriers,
      stationQueues: this.stationQueues,
      firstMileScale: this.firstMileScale,
      fleetMode: mode,
      fleet: this.fleetStats,
      balcony: { share: this.balconyShare, fallbacks: 0, unreachable: 0 },
      incidents: this.incidents,
      platform: this.platformSnapshot(),
      opsSuspended: false,
      fleetSize: 0,
      weather: this.weatherSnapshot(),
      riders: { ...this.riderStats },
    };
    this.updateZones(true);
  }

  /** 주문·드론·돌발 상황을 처음 상태로 (대응 정책과 센서 설정은 유지) */
  reset(): void {
    this.load(this.map, this.config, this.seed);
  }

  private get time(): number {
    return this.stepCount * this.dt;
  }

  getSnapshot(): SimSnapshot {
    const s = this.snapshot;
    s.time = this.time;
    s.activeAlerts = this.alerts;
    s.traffic = this.trafficStats();
    s.peakOrdersPerMin = this.peak?.perMin ?? null;
    s.policies = this.policies;
    s.hazardSettings = this.hazardSettings;
    s.firstMileScale = this.firstMileScale!;
    s.fleet = this.fleetStats;
    s.balcony = { share: this.balconyShare!, fallbacks: this.balconyFallbacks, unreachable: this.balconyUnreachable };
    s.incidents = this.incidents;
    s.platform = this.platformSnapshot();
    s.opsSuspended = this.opsSuspended;
    s.fleetSize = this.runtimes.length;
    s.weather = this.weatherSnapshot();
    s.riders = { ...this.riderStats, busy: this.riderJobs.length, queued: this.riderQueue.length };
    s.wind = this.wind;
    return s;
  }

  subscribe(fn: (e: SimEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  dispatch(cmd: SimCommand): DispatchResult {
    switch (cmd.type) {
      case 'FLY_MISSION':
        return this.flyMission(cmd);
      case 'CREATE_ORDER':
        return this.createOrder(cmd.storeId, cmd.destBuildingId, cmd.householdId);
      case 'SET_PEAK_MODE':
        if (cmd.ordersPerMin === null || cmd.ordersPerMin <= 0) this.peak = null;
        else this.peak = { perMin: cmd.ordersPerMin, nextStep: this.stepCount + this.nextArrivalSteps(cmd.ordersPerMin) };
        return { ok: true };
      case 'SET_RESERVATIONS':
        this.useReservations = cmd.enabled;
        return { ok: true };
      case 'INJECT_HAZARD':
        return this.injectHazard(cmd.spec, cmd.atSec);
      case 'CANCEL_HAZARD': {
        const h = this.hazards.find((x) => x.id === cmd.hazardId);
        if (!h) return { ok: false, reason: `없는 돌발 상황: ${cmd.hazardId}` };
        if (h.status === 'SCHEDULED') h.status = 'CANCELLED';
        else if (h.status === 'ACTIVE') this.endHazard(h, '사용자가 종료');
        return { ok: true };
      }
      case 'SET_POLICIES':
        this.policies = { ...this.policies, ...cmd.policies };
        return { ok: true };
      case 'SET_FLEET_MODE':
        // 드론 배치가 바뀌므로 처음부터 다시 시작한다
        this.fleetMode = cmd.mode;
        this.reset();
        return { ok: true };
      case 'SET_PLATFORM_FEED': {
        const was = this.feed.on;
        this.feed.on = cmd.on;
        if (cmd.peakPerMin !== undefined) this.feed.peakPerMin = Math.max(0.1, cmd.peakPerMin);
        if (cmd.startHour !== undefined) this.feed.startHour = cmd.startHour;
        if (cmd.on && !was) this.feed.nextStep = this.stepCount + this.feedArrivalSteps();
        return { ok: true };
      }
      case 'SET_FLEET_SIZE':
        this.fleetSize = Math.max(1, Math.min(60, Math.round(cmd.size)));
        this.reset();
        return { ok: true };
      case 'DRONE_COMMAND':
        return this.droneCommand(cmd.droneId, cmd.action);
      case 'ORDER_COMMAND':
        return this.orderCommand(cmd.orderId, cmd.action);
      case 'SET_OPS_SUSPEND':
        this.opsSuspended = cmd.on;
        this.log(cmd.on ? 'warn' : 'good', cmd.on ? '관제: 전체 운항 중지 (새 출발 없음)' : '관제: 운항 재개');
        return { ok: true };
      case 'SET_BALCONY_SHARE':
        // 앞으로 들어오는 주문부터 적용
        this.balconyShare = Math.min(1, Math.max(0, cmd.share));
        return { ok: true };
      case 'SET_FIRST_MILE_SCALE':
        this.firstMileScale = Math.max(0, cmd.scale);
        return { ok: true };
      case 'SET_HAZARD_SETTINGS':
        this.hazardSettings = { ...this.hazardSettings, ...cmd.settings };
        return { ok: true };
      case 'SET_WEATHER':
        this.setWeatherTarget({ ...this.weatherTarget!, ...cmd.weather }, cmd.rampSec ?? this.config.wind.rampSec);
        return { ok: true };
      case 'SET_WEATHER_AUTO':
        this.weatherAuto = cmd.on;
        this.nextAutoStep = this.stepCount;
        return { ok: true };
      case 'SCHEDULE_WEATHER': {
        const id = `W${String(++this.forecastSeq).padStart(2, '0')}`;
        this.forecasts.push({ id, at: Math.max(this.time, cmd.at), label: cmd.label, state: cmd.weather });
        this.forecasts.sort((a, b) => a.at - b.at);
        this.log('info', `예보 등록: T=${cmd.at.toFixed(0)}s 에 ${cmd.label}`);
        return { ok: true, forecastId: id };
      }
      case 'CANCEL_WEATHER':
        this.forecasts = this.forecasts.filter((f) => f.id !== cmd.id);
        return { ok: true };
    }
  }

  step(dt: number): void {
    this.stepCount++;
    const step = this.stepCount;

    this.updateWeather(dt);
    this.processHazardTimeline();
    this.processKitchens(step);
    this.processRiders(step);
    this.processCouriers(step);

    if (this.feed.on && step >= this.feed.nextStep) {
      if (this.feedRate() > 0.02) this.platformOrder();
      this.feed.nextStep = step + this.feedArrivalSteps();
    }
    if (this.peak && step >= this.peak.nextStep) {
      this.createOrder();
      this.peak.nextStep = step + this.nextArrivalSteps(this.peak.perMin);
    }

    for (const rt of this.runtimes) this.stepDrone(rt, step, dt);
    this.safetyChecks();
    if (this.useReservations) this.tacticalSeparation();
    this.checkSeparation();

    if (step % this.stepsPerSlot === 0) this.runDispatcher();
    // 바람 속에서는 실제 위치가 예측에서 조금씩 벗어나므로, 비행 중 드론의 남은 예약을 주기적으로 갱신한다
    const every = Math.round(this.config.traffic.windRereserveSec / this.dt);
    if (this.weather!.windMeanMs > 0.5 && every > 0 && step % every === 0) {
      for (const rt of this.runtimes) if (rt.mission && AIRBORNE.has(rt.drone.phase)) this.rereserve(rt, '바람 속 위치 보정');
    }
    if (step % Math.round(PRUNE_EVERY_SEC / this.dt) === 0) this.prune();
  }

  // ── 드론 진행 ──

  private stepDrone(rt: DroneRuntime, step: number, dt: number) {
    const d = rt.drone;
    if (d.phase === 'FAILED') {
      if (rt.recoverAt !== null && this.time >= rt.recoverAt - 1e-9) this.recover(rt);
      return;
    }
    const m = rt.mission;
    if (!m) {
      if (d.swapUntil !== null && this.time >= d.swapUntil - 1e-9) {
        d.battery = 1;
        d.swapUntil = null;
      }
      return;
    }

    if (m.liftPad) {
      const p = m.liftPad;
      if (d.position.z - p.z > PAD_CLEAR_M || Math.hypot(d.position.x - p.x, d.position.y - p.y) > PAD_CLEAR_M) {
        this.unlockPad(p, d.id);
        m.liftPad = null;
      }
    }

    if (m.hold) {
      // 양보 대기는 상대가 아직 가까이서 다가오고 있으면 1초씩 늘린다 (풀리자마자 다시 가속해 다가가지 않게)
      if (step >= m.hold.untilStep && m.hold.reason === 'TRAFFIC' && !m.emergencyPad && d.battery >= LOW_BATTERY_LAND && step - m.hold.startStep < MAX_TRAFFIC_HOLD_SEC / this.dt && this.trafficStillNear(rt)) {
        m.hold.untilStep = step + this.stepsPerSlot;
      }
      if (step >= m.hold.untilStep) {
        this.endHold(rt, m.hold.onEnd);
      } else {
        m.holdSteps++;
        this.updateTurbulence(rt, dt);
        stepAlongPath(d, [m.hold.point, m.hold.point], 1, this.limits, dt, rt.windAt(d.position));
        this.afterMove(rt, dt);
        return;
      }
      if (!rt.mission) return;
    }

    // 적재 시작: 격납고에서 이착륙 패드로 옮겨 화물을 싣는다 (지상이므로 공역 예약은 없다)
    // 드론 스루는 격납고 칸에서 싣고, 출발 1칸 전에 패드로 옮긴다 (패드는 이착륙에만 쓴다)
    if (m.progress.stage === 'SCHEDULED' && !m.loading && step >= m.loadStartStep && m.bay) this.startLoading(rt, false);
    if (m.progress.stage === 'SCHEDULED' && m.bay && m.loading && !m.onPad && step >= m.legs.departStep - this.stepsPerSlot) {
      if (!this.groundHold(rt) && this.tryLockPad(m.dockPad, d.id)) {
        m.onPad = true;
        d.taxi = { from: clone(d.position), to: clone(m.dockPad), start: this.time, end: this.time + this.stepsPerSlot * this.dt * 0.9 };
        d.position = clone(m.dockPad);
      } else {
        const shift = this.stepsPerSlot * 2;
        m.legs.departStep += shift;
        d.departAt = m.legs.departStep * this.dt;
        return;
      }
    }
    if (m.progress.stage === 'SCHEDULED' && !m.loading && step >= m.loadStartStep) {
      if (!this.groundHold(rt) && this.tryLockPad(m.dockPad, d.id)) this.startLoading(rt, true);
      else {
        // 패드에 아직 다른 드론이 있다: 출발을 2초 미룬다
        const shift = this.stepsPerSlot * 2;
        m.loadStartStep += shift;
        m.legs.departStep += shift;
        d.departAt = m.legs.departStep * this.dt;
        return;
      }
    }
    // 바람 속 이륙 전 상공 확인: 예약은 평균 바람 예측이라, 근접 회피로 멈춘 드론이 이륙 기둥 위에 있을 수 있다
    if (this.windy()) {
      const pr0 = m.progress;
      if (pr0.stage === 'DWELL' && step >= pr0.dwellUntilStep) {
        const bal = this.balconyTargets.get(m.stationId);
        if (this.columnBusy(rt, bal ? bal.approach : d.position)) pr0.dwellUntilStep = step + this.stepsPerSlot;
      } else if (pr0.stage === 'SCHEDULED' && step >= m.legs.departStep && this.columnBusy(rt, m.dockPad)) {
        m.legs.departStep = step + this.stepsPerSlot;
        d.departAt = m.legs.departStep * this.dt;
      }
    }
    this.updateTurbulence(rt, dt);
    const leg = this.currentLeg(m);
    // 착륙할 패드는 하강을 시작할 때 잡는다 (계획의 패드 점유 시작과 같은 시점).
    // 못 잡으면 패드 바로 위가 아니라 옆으로 비켜 기다린다 — 패드에서 이륙하는 드론과 겹치지 않게.
    // 발코니 비행의 진입점 하강은 공중 지점이라 잠그지 않는다 (벽면 잠금이 맡는다). 마지막 접근 구간만 도크를 잠근다
    const lastOut = m.progress.stage === 'OUTBOUND' && m.progress.legIndex === m.legs.out.length - 1;
    const pad = leg?.kind === 'DESCEND' && (!this.balconyTargets.has(m.stationId) || m.progress.stage !== 'OUTBOUND' || lastOut) ? leg.waypoints[leg.waypoints.length - 1] : null;
    if (pad) {
      // 하강 시작 전(아직 패드를 잡지 않았을 때)에만: 패드 위 기둥에 더 낮은 드론이 있으면 그 위로 내려가지 않는다
      const columnBlocked = this.config.traffic.padApproachGuard && this.windy() && this.padLock.get(this.padKey(pad)) !== d.id && this.descentColumnBusy(rt, pad);
      if (columnBlocked || !this.tryLockPad(pad, d.id)) {
        if (!m.padWait) {
          m.padWait = this.padWaitSpot(rt, pad);
          m.padWaitKey = this.padKey(pad);
        }
        m.padWaitSince ??= this.time;
        if (m.emergencyPad && this.time - m.padWaitSince >= EMERGENCY_PAD_WAIT_SEC) {
          // 비상착륙인데 패드가 비지 않는다: 다른 패드로
          const blocked = m.emergencyPad;
          m.padWait = null;
          m.padWaitKey = null;
          m.padWaitSince = null;
          this.safety.emergencyLandings--; // 같은 비상착륙의 목적지 변경이다
          this.emergencyLandNearest(rt, '비상착륙 패드 막힘', blocked);
          return;
        }
        stepAlongPath(d, [m.padWait, m.padWait], 1, this.limits, dt, rt.windAt(d.position));
        d.alert = '착륙 대기: 패드 사용 중';
        this.afterMove(rt, dt);
        return;
      }
      m.padWaitSince = null;
      if (m.padWait) {
        m.padWait = null;
        m.padWaitKey = null;
        if (d.alert === '착륙 대기: 패드 사용 중') d.alert = null;
      }
    }
    const legBefore = leg;
    const ev = stepMission(m.legs, m.progress, d, step, this.limits, dt, rt.windAt);
    // 패드는 PAD_CLEAR_M 이상 올라간 뒤에 놓아 준다 (공중 구간은 예약 테이블이 맡는다)
    if (ev === 'DEPART') m.liftPad = m.dockPad;
    if (ev === 'RETURN_START') m.liftPad = m.legs.back[0].waypoints[0];
    void legBefore;
    const pr = m.progress;
    switch (ev) {
      case 'DEPART': {
        if (!m.loading) this.startLoading(rt, true);
        d.departAt = null;
        d.path = m.outPath;
        d.route = m.outRoute;
        this.setPhase(rt, 'TAKEOFF');
        const o = m.orderId ? this.ordersById.get(m.orderId) : undefined;
        if (o) {
          o.status = 'IN_FLIGHT';
          o.t.takeoff = this.time;
        }
        break;
      }
      case 'LEG_CHANGE':
        if (pr.stage === 'OUTBOUND') this.setPhase(rt, m.legs.out[pr.legIndex].kind);
        break;
      case 'LANDED': {
        if (m.ferryTo) {
          this.finishFerry(rt);
          return;
        }
        d.payloadKg = 0;
        d.path = [];
        d.route = null;
        if (d.alert && !d.linkLostUntil) d.alert = null;
        this.setPhase(rt, 'LANDED');
        if (this.closedStations.has(m.stationId) && !this.balconyTargets.has(m.stationId)) {
          this.safety.closedLandings++;
          this.log('bad', `폐쇄된 ${this.stationName(m.stationId)}에 착륙 (지상 인원 위험)`, this.closedStations.get(m.stationId), d.id);
        }
        const o = m.orderId ? this.ordersById.get(m.orderId) : undefined;
        if (o && this.balconyTargets.has(m.stationId)) {
          // 발코니 도크 앞: 투입하는 동안 떠 있고, 물러나기 시작할 때 배송 완료
          o.t.landed = this.time;
          o.t.courierPickup = this.time;
          o.status = 'LAST_MILE';
        } else if (o) {
          o.t.landed = this.time;
          // 스테이션 배송원 대기열로: 배송원이 문 앞까지 나른다
          o.status = 'AT_STATION';
          (this.stationQueueById.get(m.stationId) ?? this.stationQueues[0])?.queue.push(o.id);
        }
        break;
      }
      case 'RETURN_START': {
        d.path = m.backPath;
        d.route = m.backRoute;
        this.setPhase(rt, 'RETURN');
        const o = m.orderId ? this.ordersById.get(m.orderId) : undefined;
        if (o && this.balconyTargets.has(m.stationId) && o.status === 'LAST_MILE') {
          o.status = 'DELIVERED';
          o.t.delivered = this.time;
          this.emit({ type: 'ORDER_DELIVERED', orderId: o.id });
        }
        d.dropoffLabel = null;
        break;
      }
      case 'ARRIVED_HOME':
        this.arriveHome(rt);
        return;
    }

    if (rt.mission && isAirborneStage(pr.stage)) {
      const offsets = pr.stage === 'OUTBOUND' ? m.outOffsets : m.backOffsets;
      d.pathIndex = offsets[Math.min(pr.legIndex, offsets.length - 1)] + pr.wpIndex;
    }
    this.afterMove(rt, dt);
  }

  /** 공중에 떠 있는지 (발코니 도크 앞 투입 중도 공중이다) */
  private flying(rt: DroneRuntime): boolean {
    return AIRBORNE.has(rt.drone.phase) || (rt.drone.phase === 'LANDED' && !!rt.mission && this.balconyTargets.has(rt.mission.stationId));
  }

  private afterMove(rt: DroneRuntime, dt: number) {
    const d = rt.drone;
    if (!this.flying(rt)) {
      d.weather = null;
      return;
    }
    const w = rt.lastWind;
    const ws = Math.hypot(w.x, w.y);
    const mult = batteryRateFactor(ws, this.weather!, this.config);
    const calmRate = 1 / this.config.drone.enduranceSec;
    d.battery = Math.max(0, d.battery - mult * calmRate * dt);
    const hs = Math.hypot(d.velocity.x, d.velocity.y);
    // 방위각: 북 = 0, 시계 방향
    if (hs > 0.3) d.headingRad = Math.atan2(d.velocity.x, d.velocity.y);

    // 바람 영향 지표
    const air = (d as { air?: Vec3 }).air;
    const airH = air ? Math.hypot(air.x, air.y) : hs;
    const hx = Math.sin(d.headingRad);
    const hy = Math.cos(d.headingRad);
    const head = -(w.x * hx + w.y * hy);
    const cross = Math.abs(w.x * hy - w.y * hx);
    // 일부러 경로를 벗어나 기다리는 중(패드 대기·양보·대응 대기)이면 이탈로 치지 않는다
    const xt = rt.mission?.hold || rt.mission?.padWait ? 0 : this.crossTrack(d);
    d.weather = {
      wind: { ...w },
      windMs: ws,
      headwindMs: head,
      crosswindMs: cross,
      groundSpeedMs: hs,
      airSpeedMs: airH,
      drainMult: mult,
      crossTrackM: xt,
      inWake: ws > 0 && wakeFactor(d.position, this.zones, this.weather!.windFromDeg, this.config).speed > 1.01,
    };
    const st = this.wstats;
    st.energyUsed += mult * calmRate * dt;
    st.energyCalm += calmRate * dt;
    if ((d.phase === 'CRUISE' || d.phase === 'RETURN') && Math.abs(d.velocity.z) < 0.5 && airH > 1) st.windDelaySec += dt * Math.max(0, (airH - hs) / airH);
    st.maxCrossTrackM = Math.max(st.maxCrossTrackM, xt);

    if (d.battery <= 0) this.crash(rt, '배터리 방전', undefined, { kind: 'BATTERY' });
    else if (d.battery < LOW_BATTERY_LAND && rt.mission && !rt.mission.emergencyPad && d.phase !== 'LANDED' && this.policies.BATTERY_DROP !== 'IGNORE') {
      // 양보·대기·맞바람으로 예상보다 오래 날아 배터리가 바닥: 가장 가까운 곳에 바로 내린다
      this.log('bad', `${d.id} 배터리 ${(d.battery * 100).toFixed(0)}% — 가장 가까운 곳에 비상착륙`, undefined, d.id);
      this.emergencyLandNearest(rt, '배터리 부족');
    }
  }

  /** 현재 따라가는 경로 구간에서 벗어난 수평 거리 */
  private crossTrack(d: Drone): number {
    if (d.path.length < 2 || d.pathIndex < 1) return 0;
    const a = d.path[Math.min(d.pathIndex - 1, d.path.length - 2)];
    const b = d.path[Math.min(d.pathIndex, d.path.length - 1)];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1) return 0;
    const t = Math.max(0, Math.min(1, ((d.position.x - a.x) * dx + (d.position.y - a.y) * dy) / l2));
    return Math.hypot(d.position.x - (a.x + dx * t), d.position.y - (a.y + dy * t));
  }

  // ── 날씨·바람 ──

  private setWeatherTarget(target: WeatherState, rampSec: number) {
    this.weatherFrom = { ...this.weather! };
    this.weatherTarget = { ...target };
    this.rampStart = this.time;
    this.rampEnd = this.time + Math.max(0, rampSec);
    if (rampSec <= 0) this.weather = { ...target };
  }

  private updateWeather(dt: number) {
    const t = this.time;
    // 예보
    while (this.forecasts.length && this.forecasts[0].at <= t + 1e-9) {
      const f = this.forecasts.shift()!;
      this.setWeatherTarget(f.state, this.config.wind.rampSec);
      this.log('warn', `예보대로 날씨 변화: ${f.label}`);
    }
    // 자동 변화: 30초마다 목표를 조금씩 바꾼다
    if (this.weatherAuto && this.stepCount >= this.nextAutoStep) {
      const g = this.weatherTarget!;
      const next: WeatherState = {
        ...g,
        windFromDeg: (((g.windFromDeg + this.gauss() * 15) % 360) + 360) % 360,
        windMeanMs: Math.min(16, Math.max(0, (g.windMeanMs || 1) * Math.exp(this.gauss() * 0.18))),
        gustiness: Math.min(1, Math.max(0, g.gustiness + this.gauss() * 0.08)),
      };
      this.setWeatherTarget(next, 30);
      this.nextAutoStep = this.stepCount + Math.round(30 / this.dt);
    }
    // 서서히 바뀜
    const f = this.rampEnd > this.rampStart ? Math.min(1, (t - this.rampStart) / (this.rampEnd - this.rampStart)) : 1;
    this.weather = lerpWeather(this.weatherFrom, this.weatherTarget!, f);
    this.updateZones(false);

    // 돌풍: 시간 상관 무작위 + 가끔 강한 돌풍
    const w = this.weather;
    if (w.gustiness > 0.01 && w.windMeanMs > 0.05) {
      const tau = this.config.wind.gustTauSec;
      const sigma = 0.35 * w.gustiness;
      this.gustOU += (-this.gustOU / tau) * dt + sigma * Math.sqrt((2 * dt) / tau) * this.gauss();
      if (this.rng.next() < ((w.gustiness * 1.5) / 60) * dt) this.gustEvent = Math.max(this.gustEvent, (0.5 + 0.7 * this.rng.next()) * w.gustiness);
      this.gustEvent *= Math.exp(-dt / 3);
    } else {
      this.gustOU = 0;
      this.gustEvent = 0;
    }
    this.gustCoef = this.gustOU + this.gustEvent;
    this.gust10 = w.windMeanMs * (1 + Math.max(0, this.gustCoef));
    // 운항 판단은 최근 3초 최대 돌풍으로 (깜박임 방지)
    if (this.stepCount % this.stepsPerSlot === 0) {
      this.gustWindow.push(this.gust10);
      if (this.gustWindow.length > 3) this.gustWindow.shift();
    }
    const gustMax = Math.max(this.gust10, ...this.gustWindow);
    const st = flightStatus(w.windMeanMs, gustMax, this.config);
    if (st.level === 'SUSPENDED' && this.flight.level !== 'SUSPENDED') {
      this.wstats.suspensions++;
      this.log('bad', `🌬 운항 중단 — ${st.reason}. 새 출발을 멈추고 주문은 라이더로`);
    } else if (st.level !== 'SUSPENDED' && this.flight.level === 'SUSPENDED') {
      this.log('good', '🌬 바람이 약해져 운항 재개');
    }
    this.flight = st;
    if (st.level === 'SUSPENDED') this.wstats.suspendedSec += dt;
    this.wind = { fromDirRad: (w.windFromDeg * Math.PI) / 180, meanSpeed: w.windMeanMs, gustSpeed: this.gust10 };

    // 평균 바람이 바뀌면 (예측에 쓰는) 궤적 캐시를 버린다
    const sig = `${Math.round(w.windFromDeg / 10)}|${Math.round(w.windMeanMs * 2)}|${w.gustiness > 0.05 ? 1 : 0}`;
    if (sig !== this.windSig) {
      this.windSig = sig;
      this.candidateCache.clear();
    }
  }

  private updateZones(force: boolean) {
    const dir = this.weather!.windFromDeg;
    if (!force && Math.abs(((dir - this.zonesDir + 540) % 360) - 180) < 2) return;
    this.zonesDir = dir;
    this.zones = wakeZones(this.map, dir, this.config);
  }

  private gauss(): number {
    const u = Math.max(1e-12, this.rng.next());
    const v = this.rng.next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** 드론마다 다른 작은 난류 */
  private updateTurbulence(rt: DroneRuntime, dt: number) {
    const w = this.weather!;
    if (w.windMeanMs <= 0.05) {
      rt.turb.x = rt.turb.y = rt.turb.z = 0;
      return;
    }
    const sigma = this.config.wind.turbulenceRatio * w.windMeanMs * shearFactor(rt.drone.position.z, this.config) * (1 + w.gustiness);
    const tau = 2;
    const k = sigma * Math.sqrt((2 * dt) / tau);
    rt.turb.x += (-rt.turb.x / tau) * dt + k * this.gauss();
    rt.turb.y += (-rt.turb.y / tau) * dt + k * this.gauss();
    rt.turb.z += (-rt.turb.z / tau) * dt + k * 0.3 * this.gauss();
  }

  /** 드론이 받는 실제 바람: 평균(고도·빌딩풍) × (1 + 돌풍) + 난류 */
  private windAtDrone(rt: DroneRuntime, p: Vec3): Vec3 {
    const w = this.weather!;
    if (w.windMeanMs <= 0.05) {
      rt.lastWind = ZERO;
      return ZERO;
    }
    const mean = meanWindAt(p, w, this.zones, this.config);
    const k = 1 + this.gustCoef * wakeFactor(p, this.zones, w.windFromDeg, this.config).gust;
    const out = { x: mean.x * k + rt.turb.x, y: mean.y * k + rt.turb.y, z: rt.turb.z };
    rt.lastWind = out;
    return out;
  }

  /** 경로 예측용 평균 바람 (돌풍·난류 없음, 결정적) */
  private meanWindSampler(): ((p: Vec3) => Vec3) | undefined {
    const w = { ...this.weather! };
    if (w.windMeanMs <= 0.05) return undefined;
    const zones = this.zones;
    return (p) => meanWindAt(p, w, zones, this.config);
  }

  /** 바람이 셀수록·돌풍이 클수록 예약 여유를 키운다 (돌풍·난류로 예측 위치에서 벗어나는 만큼) */
  private windBuffer(): { time: boolean; marginM: number } {
    const w = this.weather!;
    if (w.windMeanMs <= 0.5) return { time: false, marginM: 0 };
    const atCruise = w.windMeanMs * shearFactor(this.config.altitude.cruiseM, this.config);
    const t = this.config.traffic;
    return { time: true, marginM: Math.min(t.windMarginMaxM, t.windMarginBaseM + t.windMarginPerMs * atCruise * (0.5 + w.gustiness)) };
  }

  private sensorRange(): number {
    return this.hazardSettings.sensorRangeM * sensorFactor(this.weather!, this.config);
  }

  private isSuspended(): boolean {
    return this.flight.level === 'SUSPENDED' || this.opsSuspended;
  }

  private weatherSnapshot(): WeatherSnapshot {
    const w = this.weather!;
    const cruise = this.config.altitude.cruiseM;
    return {
      state: { ...w },
      target: { ...this.weatherTarget! },
      auto: this.weatherAuto,
      mean10: w.windMeanMs,
      gust10: this.gust10,
      meanCruise: w.windMeanMs * shearFactor(cruise, this.config),
      status: this.flight,
      sensorFactor: sensorFactor(w, this.config),
      capacityFactor: batteryCapacityFactor(w, this.config),
      drainAtCruise: batteryRateFactor(w.windMeanMs * shearFactor(cruise, this.config), w, this.config),
      stats: { ...this.wstats },
      wakeZones: this.zones,
      forecasts: this.forecasts,
    };
  }

  // ── 라이더 (운항 중단 시) ──

  private destCenter(o: Order): [number, number] {
    const dest = this.map.buildings.find((b) => b.id === o.destBuildingId)!;
    return dest.footprint.reduce(([sx, sy], [x, y]) => [sx + x / dest.footprint.length, sy + y / dest.footprint.length], [0, 0]);
  }

  private toRider(o: Order, why: string) {
    o.mode = 'RIDER';
    o.status = 'RIDER_ASSIGNED';
    o.droneId = null;
    o.t.riderQueued = this.time;
    const store = this.map.stores.find((s) => s.id === o.storeId)!;
    const [dx, dy] = this.destCenter(o);
    const r = this.config.rider;
    const roadM = Math.hypot(dx - store.position.x, dy - store.position.y) * 1.3;
    this.wstats.riderOrders++;
    this.riderStats.orders++;
    this.riderStats.costWon += r.feeBaseWon + (r.feePerKmWon * roadM) / 1000;
    if (r.count == null) {
      // 무제한 모델: 바로 배정, 가게 도착까지 고정 시간
      o.t.assigned = this.time;
      const dur = r.pickupWaitSec + roadM / r.speedMs + r.handoffSec;
      o.t.riderPickup = this.time + r.pickupWaitSec;
      this.riderJobs.push({ orderId: o.id, doneStep: this.stepCount + Math.round(dur / this.dt), riderIdx: -1, pickupStep: 0 });
      this.log('info', `주문 ${o.id} 라이더 배정 (${why}, 약 ${Math.round(dur / 60)}분)`);
      return;
    }
    this.riderQueue.push(o.id);
    this.riderStats.maxQueued = Math.max(this.riderStats.maxQueued, this.riderQueue.length);
    this.log('info', `주문 ${o.id} 라이더 요청 (${why}, 대기 ${this.riderQueue.length}건)`);
  }

  /** 줄 선 주문을 비어 있는 라이더에게: 주문 순서대로, 그 가게에 가장 가까운 라이더 */
  private assignRiders() {
    const r = this.config.rider;
    while (this.riderQueue.length) {
      const o = this.ordersById.get(this.riderQueue[0]);
      if (!o || o.status !== 'RIDER_ASSIGNED') {
        this.riderQueue.shift();
        continue;
      }
      const store = this.map.stores.find((s) => s.id === o.storeId)!;
      let best = -1;
      let bestD = Infinity;
      this.riderPool.forEach((p, i) => {
        if (p.busy) return;
        const d = Math.hypot(p.x - store.position.x, p.y - store.position.y);
        if (d < bestD) [best, bestD] = [i, d];
      });
      if (best < 0) return;
      this.riderQueue.shift();
      const [dx, dy] = this.destCenter(o);
      const toStore = r.acceptSec + (bestD * 1.3) / r.speedMs;
      const dur = toStore + (Math.hypot(dx - store.position.x, dy - store.position.y) * 1.3) / r.speedMs + r.handoffSec;
      this.riderPool[best].busy = true;
      o.t.assigned = this.time;
      this.riderStats.waitSecSum += this.time - (o.t.riderQueued ?? this.time);
      this.riderJobs.push({ orderId: o.id, doneStep: this.stepCount + Math.round(dur / this.dt), riderIdx: best, pickupStep: this.stepCount + Math.round(toStore / this.dt) });
      this.log('info', `주문 ${o.id} 라이더 ${best + 1} 배정 (약 ${Math.round(dur / 60)}분)`);
    }
  }

  private processRiders(step: number) {
    if (this.isSuspended()) {
      // 포장이 끝났는데 드론이 못 뜨면 라이더가 가게에서 바로 가져간다
      for (const k of this.kitchens) {
        while (k.ready.length) this.toRider(this.ordersById.get(k.ready.shift()!)!, '운항 중단');
      }
    }
    if (this.riderJobs.length) {
      this.riderJobs = this.riderJobs.filter((j) => {
        const o = this.ordersById.get(j.orderId);
        if (j.riderIdx >= 0 && o && o.t.riderPickup === undefined && step >= j.pickupStep) o.t.riderPickup = this.time;
        if (step < j.doneStep) return true;
        if (o) {
          o.status = 'DELIVERED';
          o.t.delivered = this.time;
          this.emit({ type: 'ORDER_DELIVERED', orderId: o.id });
          if (j.riderIdx >= 0) {
            const [x, y] = this.destCenter(o);
            this.riderPool[j.riderIdx] = { x, y, busy: false };
          }
        } else if (j.riderIdx >= 0) this.riderPool[j.riderIdx].busy = false;
        return false;
      });
    }
    if (this.riderQueue.length) this.assignRiders();
  }

  private arriveHome(rt: DroneRuntime) {
    const d = rt.drone;
    const m = rt.mission!;
    // 격납고로 들어가거나 (비상착륙이면 그대로 남는다)
    // 평소 복귀면 이번 비행에 잡은 패드(발코니 진입점 포함)를 모두 놓는다
    if (!m.emergencyPad) this.unlockAll(d.id);
    if (m.liftPad) this.unlockPad(m.liftPad, d.id);
    d.dropoffLabel = null;
    const home = this.dockPads.get(d.homeDockId)!;
    const atHome = !m.emergencyPad || home.some((p) => p.x === m.emergencyPad!.x && p.y === m.emergencyPad!.y);
    rt.mission = null;
    d.path = [];
    d.route = null;
    d.orderId = null;
    d.cruiseAltM = null;
    d.ferryTo = null;
    d.velocity = { x: 0, y: 0, z: 0 };
    rt.idleSinceStep = this.stepCount;
    if (!atHome) {
      // 다른 곳에 비상착륙: 회수 전까지 운용 불가
      this.table.release(d.id, 0);
      this.releaseBusy(d.id);
      d.alert = '비상착륙 (회수 필요)';
      rt.recoverAt = this.time + this.config.drone.recoverSec;
      this.setPhase(rt, 'FAILED');
      this.log('warn', `${d.id} 비상착륙 완료 — 회수 필요`, undefined, d.id);
      return;
    }
    // 패드에서 격납고로
    d.taxi = { from: clone(d.position), to: clone(rt.slot), start: this.time, end: this.time + TAXI_SEC };
    d.position = clone(rt.slot);
    if (!d.linkLostUntil) d.alert = null;
    this.setPhase(rt, 'IDLE');
    if (d.battery < this.config.drone.swapBelowBattery) d.swapUntil = this.time + this.config.drone.batterySwapSec;
  }

  /**
   * 비행 중 근접 회피: 예약은 평균 바람으로 예측한 궤적이라 돌풍·난류로 조금씩 어긋날 수 있다.
   * 두 드론이 (최소 이격 + 여유) 안으로 다가오면 늦게 출발한 쪽이 잠깐 멈춰 양보한다.
   */
  private tacticalSeparation() {
    const t = this.config.traffic;
    // 바람이 없으면 예약대로 정확히 날므로 필요 없다 (오히려 지연이 연쇄된다)
    if (t.tacticalExtraM < 0 || this.weather!.windMeanMs <= 0.5) return;
    // 지금 속도로 lookahead 초 안에 (최소 이격 + 여유)보다 가까워질 쌍을 찾는다 (최근접점, CPA)
    const sepBase = t.minSeparationM + t.tacticalExtraM;
    const look = t.tacticalLookaheadSec;
    const air = this.runtimes.filter((r) => r.mission && this.flying(r));
    // 발코니 투입 중인 드론은 멈출 수 없으므로 상대가 양보한다
    const dwelling = (r: DroneRuntime) => r.drone.phase === 'LANDED';
    for (let i = 0; i < air.length; i++) {
      for (let j = i + 1; j < air.length; j++) {
        const a = air[i].drone;
        const b = air[j].drone;
        // 멈추는 데도 거리가 든다: 빠른 쪽 제동 거리의 일부만큼 일찍 양보를 시작한다
        const vmax = Math.max(Math.hypot(a.velocity.x, a.velocity.y, a.velocity.z), Math.hypot(b.velocity.x, b.velocity.y, b.velocity.z));
        const sepGoal = sepBase + BRAKE_FACTOR * (vmax * vmax) / (2 * this.config.drone.maxAccelMs2);
        const rx = a.position.x - b.position.x;
        const ry = a.position.y - b.position.y;
        const rz = a.position.z - b.position.z;
        const d2 = rx * rx + ry * ry + rz * rz;
        if (d2 > 150 * 150) continue;
        const vx = a.velocity.x - b.velocity.x;
        const vy = a.velocity.y - b.velocity.y;
        const vz = a.velocity.z - b.velocity.z;
        const v2 = vx * vx + vy * vy + vz * vz;
        const tc = v2 > 1e-6 ? Math.min(look, Math.max(0, -(rx * vx + ry * vy + rz * vz) / v2)) : 0;
        const cx = rx + vx * tc;
        const cy = ry + vy * tc;
        const cz = rz + vz * tc;
        if (cx * cx + cy * cy + cz * cz > sepGoal * sepGoal) continue;
        if (tc <= 0 && d2 > sepGoal * sepGoal) continue;
        // 누가 멈춰야 실제로 피해지는지 본다: X 가 멈추면 상대만 움직이므로 상대 속도로 최근접점을 다시 계산
        const ifStops = (x: Drone, o: Drone) => {
          const ox = o.position.x - x.position.x;
          const oy = o.position.y - x.position.y;
          const oz = o.position.z - x.position.z;
          const w2 = o.velocity.x ** 2 + o.velocity.y ** 2 + o.velocity.z ** 2;
          const tt = w2 > 1e-6 ? Math.min(look, Math.max(0, -(ox * o.velocity.x + oy * o.velocity.y + oz * o.velocity.z) / w2)) : 0;
          return Math.hypot(ox + o.velocity.x * tt, oy + o.velocity.y * tt, oz + o.velocity.z * tt);
        };
        const later = air[i].mission!.legs.departStep >= air[j].mission!.legs.departStep ? air[i] : air[j];
        const earlier = later === air[i] ? air[j] : air[i];
        const dLater = ifStops(later.drone, earlier.drone);
        const dEarlier = ifStops(earlier.drone, later.drone);
        // 늦게 출발한 쪽이 멈춰서 해결되면 그쪽이, 아니면 더 멀어지는 쪽이 양보한다
        let yielder = dLater >= sepGoal ? later : dEarlier >= sepGoal ? earlier : dLater >= dEarlier ? later : earlier;
        // 수직 상승 중인데 바로 위(수평 이격 안)에 다른 드론이 있으면 올라가던 쪽이 멈춘다 (멈춘 드론 아래로 치고 올라가지 않게)
        const climbingUnder = (x: DroneRuntime, o: DroneRuntime) =>
          x.drone.velocity.z > 0.5 && Math.hypot(x.drone.velocity.x, x.drone.velocity.y) < 1 && o.drone.position.z > x.drone.position.z &&
          Math.hypot(o.drone.position.x - x.drone.position.x, o.drone.position.y - x.drone.position.y) < sepGoal;
        if (climbingUnder(air[i], air[j])) yielder = air[i];
        else if (climbingUnder(air[j], air[i])) yielder = air[j];
        if (dwelling(yielder)) yielder = yielder === later ? earlier : later;
        if (dwelling(yielder)) continue;
        // 배터리가 적은 쪽은 양보하지 않는다 (대기가 길어지면 방전된다)
        const otherOf = (x: DroneRuntime) => (x === later ? earlier : later);
        if (yielder.drone.battery < LOW_BATTERY_PRIORITY && otherOf(yielder).drone.battery >= LOW_BATTERY_PRIORITY && !dwelling(otherOf(yielder))) yielder = otherOf(yielder);
        // 비상착륙 중이거나 배터리가 바닥이면 절대 멈추지 않는다: 상대가 양보한다 (둘 다면 둘 다 그대로)
        const urgent = (x: DroneRuntime) => !!x.mission?.emergencyPad || x.drone.battery < LOW_BATTERY_LAND;
        if (urgent(yielder)) {
          const o = otherOf(yielder);
          if (dwelling(o)) continue;
          if (urgent(o)) {
            // 둘 다 급하다: 예전에는 둘 다 그대로 날아 부딪힐 수 있었다. 보호를 켜면 배터리가 더 많은 쪽이 잠깐 멈춘다
            if (!t.padApproachGuard) continue;
            if (o.drone.battery > yielder.drone.battery) yielder = o;
          } else yielder = o;
        }
        // 교착 풀기: 이번 비행에서 오래 기다린 드론(DEADLOCK_WAIT_SEC 이상)에게 길을 준다.
        // 서로 길을 막은 채 멈춰 있으면(교차 경로) 누가 움직여도 다시 멈춰 배터리만 닳는다 — 상대가 경로 옆으로 비켜 선다
        if (t.padApproachGuard) {
          // 기다린 시간이 같으면(나란히 날며 함께 멈춤) 먼저 출발한 쪽이 길을 받는다
          const rank = (x: DroneRuntime) => x.mission!.holdSteps * this.dt + (x === earlier ? 0.5 : 0);
          const o = otherOf(yielder);
          const waited = Math.max(yielder.mission!.holdSteps, o.mission!.holdSteps) * this.dt >= DEADLOCK_WAIT_SEC;
          if (waited && rank(yielder) > rank(o) && !urgent(o) && !dwelling(o)) yielder = o;
          const pri = otherOf(yielder);
          if (waited && rank(pri) > rank(yielder) && !urgent(yielder) && !dwelling(yielder)) {
            if (yielder.mission!.hold) {
              const np = this.stepAsideFrom(yielder.drone, pri.drone, sepGoal + 2);
              if (np && yielder.mission!.hold.reason === 'TRAFFIC') {
                yielder.mission!.hold.point = np;
                yielder.mission!.hold.untilStep = Math.max(yielder.mission!.hold.untilStep, this.stepCount + Math.round(t.tacticalHoldSec / this.dt));
              }
            } else this.startHold(yielder, this.stepAsideFrom(yielder.drone, pri.drone, sepGoal + 2) ?? clone(yielder.drone.position), t.tacticalHoldSec, 'TRAFFIC', 'RESUME');
            // 길을 받은 쪽이 양보 대기 중이면 바로 출발시킨다
            const ph = pri.mission!.hold;
            if (ph && ph.reason === 'TRAFFIC') ph.untilStep = Math.min(ph.untilStep, this.stepCount);
            continue;
          }
        }
        // 고른 쪽이 이미 멈춰 있으면, 움직이는 상대가 멈춰야 한다
        const otherRt = yielder === later ? earlier : later;
        if (yielder.mission!.hold && !otherRt.mission!.hold && !dwelling(otherRt) && !urgent(otherRt)) yielder = otherRt;
        if (yielder.mission!.hold) {
          // 이미 멈춰 있는데도 가깝다 (둘 다 대기 중이거나 바람에 밀림): 양보 대기 중인 쪽이 상대에게서 비켜 선다
          const d = Math.sqrt(d2);
          if (d >= sepGoal) continue;
          const mover = yielder.mission!.hold.reason === 'TRAFFIC' ? yielder : (yielder === later ? earlier : later);
          const h = mover.mission!.hold;
          if (!h || h.reason !== 'TRAFFIC' || urgent(mover)) continue;
          const other = mover === air[i] ? b : a;
          const me = mover.drone;
          const ux = (me.position.x - other.position.x) / (d || 1);
          const uy = (me.position.y - other.position.y) / (d || 1);
          const uz = (me.position.z - other.position.z) / (d || 1);
          const push = sepGoal + 2 - d;
          // 최저 고도 아래(옥상 패드에서 막 뜬 드론)면 그 높이보다 위로 올리지 않는다 — 위에 있는 상대 쪽으로 치고 올라가지 않게
          const floorZ = Math.min(this.config.pathfinding.minAltitudeM, me.position.z);
          const np = { x: me.position.x + ux * push, y: me.position.y + uy * push, z: Math.max(floorZ, me.position.z + uz * push) };
          // 비켜 선 자리가 건물 안전 여유 안이면 비키지 않는다 (건물 쪽으로 밀어 넣지 않게)
          if (!this.clearOfBuildings(np)) continue;
          h.point = np;
          h.untilStep = Math.max(h.untilStep, this.stepCount + Math.round(t.tacticalHoldSec / this.dt));
          continue;
        }
        this.startHold(yielder, clone(yielder.drone.position), t.tacticalHoldSec, 'TRAFFIC', 'RESUME');
      }
    }
  }

  private checkSeparation() {
    const airborne = this.runtimes.filter((r) => this.flying(r)).map((r) => r.drone);
    const pairs = findSeparationViolations(airborne, this.config.traffic.minSeparationM);
    if (pairs.length === 0 && this.activePairs.size === 0) return;
    const next = new Map<string, SimEvent>();
    const collide: [DroneRuntime, DroneRuntime, number][] = [];
    for (const p of pairs) {
      const key = `${p.a}|${p.b}`;
      const ev: SimEvent = { type: 'SEPARATION_VIOLATION', droneIds: [p.a, p.b], distM: p.distM, t: this.time };
      next.set(key, ev);
      const ra = this.byId.get(p.a)!;
      const rb = this.byId.get(p.b)!;
      if (!this.activePairs.has(key)) {
        this.violationEvents++;
        this.emit(ev);
        this.pairIncident.set(key, this.recordSeparation(ra, rb, p.distM));
      } else {
        const inc = this.pairIncident.get(key);
        if (inc && p.distM < (inc.distM ?? Infinity)) inc.distM = p.distM;
      }
      if (p.distM < this.config.hazards.collisionM) collide.push([ra, rb, p.distM]);
    }
    for (const key of this.activePairs.keys()) {
      if (next.has(key)) continue;
      const inc = this.pairIncident.get(key);
      if (inc) inc.endT = this.time;
      this.pairIncident.delete(key);
    }
    this.activePairs = next;
    // 드론끼리 충돌 거리 안: 둘 다 추락
    for (const [ra, rb, dist] of collide) {
      if (isFailed(ra.drone) || isFailed(rb.drone)) continue;
      this.crash(ra, `${rb.drone.id} 와 공중 충돌`, undefined, { kind: 'MIDAIR', other: rb, distM: dist });
      this.crash(rb, `${ra.drone.id} 와 공중 충돌`, undefined, { kind: 'MIDAIR', other: ra, distM: dist, skipIncident: true });
    }
    this.alerts = [...next.values()];
  }

  // ── 돌발 상황: 주입·타임라인 ──

  private injectHazard(spec: HazardSpec, atSec?: number): DispatchResult {
    const err = this.validateHazard(spec);
    if (err) return { ok: false, reason: err };
    const id = `H${String(++this.hazardSeq).padStart(2, '0')}`;
    const at = atSec === undefined ? this.time : Math.max(this.time, atSec);
    this.hazards.push({ id, spec, at, status: 'SCHEDULED' });
    if (at > this.time + 1e-9) this.log('info', `${hazardName(spec)} 예약 (T=${at.toFixed(0)}s)`, id);
    return { ok: true, hazardId: id };
  }

  private validateHazard(spec: HazardSpec): string | null {
    switch (spec.kind) {
      case 'TFR':
        return spec.radiusM > 0 ? null : '반경은 0보다 커야 합니다';
      case 'OBSTACLE':
        return spec.sizeM > 0 && spec.heightM > 0 ? null : '크기·높이는 0보다 커야 합니다';
      case 'INTRUDER':
        return spec.speedMs > 0 ? null : '속도는 0보다 커야 합니다';
      case 'BATTERY_DROP':
        if (spec.droneId && !this.byId.has(spec.droneId)) return `없는 드론: ${spec.droneId}`;
        return spec.toPercent >= 0 && spec.toPercent <= 100 ? null : '잔량은 0~100% 입니다';
      case 'LINK_LOSS':
        if (spec.droneId && !this.byId.has(spec.droneId)) return `없는 드론: ${spec.droneId}`;
        return spec.durationSec > 0 ? null : '지속 시간은 0보다 커야 합니다';
      case 'STATION_CLOSED':
        return this.stations.has(spec.stationId) ? null : `없는 스테이션: ${spec.stationId}`;
    }
  }

  private hazardEnd(h: HazardState): number | null {
    const s = h.spec;
    switch (s.kind) {
      case 'TFR':
        return s.durationSec ? h.at + s.durationSec : null;
      case 'OBSTACLE':
        return null;
      case 'INTRUDER':
      case 'LINK_LOSS':
      case 'STATION_CLOSED':
        return h.at + s.durationSec;
      case 'BATTERY_DROP':
        return h.at;
    }
  }

  private processHazardTimeline() {
    for (const h of this.hazards) {
      if (h.status === 'SCHEDULED' && this.time >= h.at - 1e-9) this.activateHazard(h);
      if (h.status === 'ACTIVE') {
        const end = this.hazardEnd(h);
        if (end !== null && this.time >= end - 1e-9 && h.spec.kind !== 'BATTERY_DROP') this.endHazard(h, '지속 시간 종료');
        if (h.spec.kind === 'INTRUDER') {
          const p = intruderPosition(h.spec, this.time - h.at);
          h.position = p;
          const b = this.map.bounds;
          const m = INTRUDER_EXIT_MARGIN_M;
          if (p.x < b.minX - m || p.x > b.maxX + m || p.y < b.minY - m || p.y > b.maxY + m) this.endHazard(h, '구역 이탈');
        }
      }
    }
  }

  private activateHazard(h: HazardState) {
    h.status = 'ACTIVE';
    const s = h.spec;
    switch (s.kind) {
      case 'TFR':
        this.log('warn', `임시 비행금지구역 발령 (반경 ${s.radiusM}m) — UTM 방송`, h.id);
        this.rebuildPlanner();
        this.respondToAirspaceHazard(h, null);
        break;
      case 'OBSTACLE':
        h.discovered = false;
        this.log('warn', `미등록 장애물 출현 (높이 ${s.heightM}m) — UTM 은 모름, 센서 탐지 필요`, h.id);
        break;
      case 'INTRUDER':
        h.position = intruderPosition(s, 0);
        this.log('warn', `비협조 비행체 진입 (${s.altitudeM}m, ${s.speedMs}m/s, ADS-B ${s.adsb ? '있음' : '없음'})`, h.id);
        break;
      case 'BATTERY_DROP': {
        const rt = this.pickTarget(s.droneId);
        h.status = 'ENDED';
        h.endedAt = this.time;
        if (!rt) {
          this.log('info', '배터리 급감: 대상 드론이 없습니다', h.id);
          return;
        }
        h.targetDroneId = rt.drone.id;
        rt.drone.battery = Math.min(rt.drone.battery, s.toPercent / 100);
        this.log('bad', `${rt.drone.id} 배터리 급감 → ${s.toPercent}%`, h.id, rt.drone.id);
        if (!rt.mission || !AIRBORNE.has(rt.drone.phase)) return;
        const p = this.policies.BATTERY_DROP;
        if (p === 'RTH') this.returnHome(rt, '배터리 급감');
        else if (p === 'NEAREST') this.emergencyLandNearest(rt, '배터리 급감');
        else this.log('info', `${rt.drone.id} 대응 없음 — 비행 계속`, h.id, rt.drone.id);
        break;
      }
      case 'LINK_LOSS': {
        const rt = this.pickTarget(s.droneId);
        if (!rt) {
          h.status = 'ENDED';
          h.endedAt = this.time;
          this.log('info', '통신 두절: 대상 드론이 없습니다', h.id);
          return;
        }
        h.targetDroneId = rt.drone.id;
        rt.linkLostUntilStep = this.stepCount + Math.round(s.durationSec / this.dt);
        rt.drone.linkLostUntil = this.time + s.durationSec;
        rt.drone.alert = '통신두절';
        this.log('bad', `${rt.drone.id} 통신 두절 (${s.durationSec}s) — UTM 지시 수신 불가`, h.id, rt.drone.id);
        if (!rt.mission || !AIRBORNE.has(rt.drone.phase)) return;
        const p = this.policies.LINK_LOSS;
        if (p === 'RTH') this.returnHome(rt, '통신두절');
        else if (p === 'HOLD_RTH') this.startHold(rt, clone(rt.drone.position), this.hazardSettings.linkLossHoldSec, 'LINK', 'RTH', h.id);
        else this.log('info', `${rt.drone.id} 자율 비행 계속`, h.id, rt.drone.id);
        break;
      }
      case 'STATION_CLOSED':
        this.closedStations.set(s.stationId, h.id);
        this.log('warn', `${this.stationName(s.stationId)} 폐쇄 (${s.durationSec}s)`, h.id);
        this.respondToStationClosure(h, s.stationId);
        break;
    }
  }

  private endHazard(h: HazardState, why: string) {
    h.status = 'ENDED';
    h.endedAt = this.time;
    const s = h.spec;
    this.log('info', `${hazardName(s)} 종료 (${why})`, h.id);
    switch (s.kind) {
      case 'TFR':
        this.rebuildPlanner();
        break;
      case 'OBSTACLE':
        if (h.discovered) this.rebuildPlanner();
        break;
      case 'INTRUDER':
        // 대기 중인 드론은 safetyChecks 에서 재개된다
        break;
      case 'LINK_LOSS': {
        const rt = h.targetDroneId ? this.byId.get(h.targetDroneId) : undefined;
        if (!rt) break;
        rt.linkLostUntilStep = null;
        rt.drone.linkLostUntil = null;
        if (rt.drone.alert === '통신두절' || rt.drone.alert === holdLabel.LINK) rt.drone.alert = null;
        this.log('good', `${rt.drone.id} 통신 복구`, h.id, rt.drone.id);
        // 통신이 돌아오면 대기를 풀고, 그동안 놓친 UTM 정보(비행금지·폐쇄)를 다시 확인한다
        if (rt.mission?.hold?.reason === 'LINK') this.endHold(rt, 'RESUME');
        for (const other of this.hazards) {
          if (other.status !== 'ACTIVE') continue;
          if (other.spec.kind === 'TFR' || (other.spec.kind === 'OBSTACLE' && other.discovered)) this.respondToAirspaceHazard(other, rt);
          if (other.spec.kind === 'STATION_CLOSED') this.respondToStationClosure(other, other.spec.stationId, rt);
        }
        break;
      }
      case 'STATION_CLOSED':
        this.closedStations.delete(s.stationId);
        for (const rt of this.runtimes) {
          if (rt.mission?.hold?.reason === 'STATION' && rt.mission.hold.hazardId === h.id) this.endHold(rt, 'RESUME');
        }
        break;
      case 'BATTERY_DROP':
        break;
    }
  }

  private pickTarget(droneId: string | null): DroneRuntime | undefined {
    if (droneId) return this.byId.get(droneId);
    const flying = this.runtimes.filter((r) => AIRBORNE.has(r.drone.phase) && r.drone.phase !== 'HOLD');
    return flying.length ? this.rng.pick(flying) : undefined;
  }

  private linkOk(rt: DroneRuntime): boolean {
    return rt.linkLostUntilStep === null;
  }

  /** 계획기를 현재 공역(기본 지도 + 활성 비행금지 + 탐지된 장애물)으로 다시 만든다 */
  private rebuildPlanner() {
    const zones = this.hazards
      .filter((h) => h.status === 'ACTIVE' && h.spec.kind === 'TFR')
      .map((h) => tfrAsZone(h.id, h.spec as Extract<HazardSpec, { kind: 'TFR' }>, this.config.altitude.maxM));
    const obstacles = this.hazards
      .filter((h) => h.status === 'ACTIVE' && h.spec.kind === 'OBSTACLE' && h.discovered)
      .map((h) => obstacleAsBuilding(h.id, h.spec as Extract<HazardSpec, { kind: 'OBSTACLE' }>));
    this.planner =
      zones.length || obstacles.length
        ? new PathPlanner(
            { ...this.map, noFlyZones: [...this.map.noFlyZones, ...zones], buildings: [...this.map.buildings, ...obstacles] },
            this.config,
          )
        : this.basePlanner;
    this.routeCache.clear();
    this.candidateCache.clear();
  }

  /** 비행금지구역·탐지된 장애물: 남은 경로가 걸리는 드론에 정책을 적용한다 (only: 특정 드론만) */
  private respondToAirspaceHazard(h: HazardState, only: DroneRuntime | null, discoverer?: string) {
    const s = h.spec;
    if (s.kind !== 'TFR' && s.kind !== 'OBSTACLE') return;
    const pf = this.config.pathfinding;
    const margin = s.kind === 'TFR' ? pf.noFlyMarginM : pf.buildingClearanceM;
    const hits = (path: readonly Vec3[]) => pathHitsHazard(path, s, margin, pf.verticalClearanceM);

    for (const rt of only ? [only] : this.runtimes) {
      const m = rt.mission;
      const d = rt.drone;
      if (!m || d.phase === 'FAILED') continue;
      if (!this.linkOk(rt) && d.id !== discoverer) {
        if (hits([d.position, ...d.path.slice(d.pathIndex)])) {
          this.log('bad', `${d.id} 통신두절로 ${hazardName(s)} 정보를 받지 못함`, h.id, d.id);
        }
        continue;
      }
      const stage = m.progress.stage;
      if (stage === 'SCHEDULED') {
        if (hits(m.outPath) || hits(m.backPath)) this.cancelScheduled(rt, `${hazardName(s)}로 경로 무효`);
        continue;
      }
      if (stage === 'DWELL') {
        if (hits(m.backPath)) this.replanBack(rt);
        continue;
      }
      const remaining = [clone(d.position), ...d.path.slice(d.pathIndex)];
      if (!hits(remaining)) {
        // 앞으로 갈 복귀 경로만 걸리면 조용히 다시 계획한다
        if (stage === 'OUTBOUND' && hits(m.backPath)) this.replanBack(rt);
        continue;
      }
      if (s.kind === 'TFR') {
        const p = this.policies.TFR;
        if (p === 'IGNORE') this.log('warn', `${d.id} 비행금지구역 경보 무시 — 경로 유지`, h.id, d.id);
        else if (p === 'RTH' && stage === 'OUTBOUND') this.returnHome(rt, '비행금지구역');
        else this.reroute(rt, '비행금지구역', h.id);
      } else {
        const p = this.policies.OBSTACLE;
        if (p === 'IGNORE') this.log('warn', `${d.id} 장애물 정보 무시 — 경로 유지`, h.id, d.id);
        else if (p === 'HOLD_RTH') this.startHold(rt, clone(d.position), this.config.hazards.obstacleHoldSec, 'OBSTACLE', 'RTH', h.id);
        else this.reroute(rt, '장애물 회피', h.id);
      }
    }
  }

  private respondToStationClosure(h: HazardState, stationId: string, only: DroneRuntime | null = null) {
    for (const rt of only ? [only] : this.runtimes) {
      const m = rt.mission;
      const d = rt.drone;
      if (!m || m.stationId !== stationId || d.phase === 'FAILED') continue;
      const stage = m.progress.stage;
      if (stage !== 'SCHEDULED' && stage !== 'OUTBOUND') continue;
      if (!this.linkOk(rt)) {
        this.log('bad', `${d.id} 통신두절로 스테이션 폐쇄를 모름`, h.id, d.id);
        continue;
      }
      if (stage === 'SCHEDULED') {
        this.cancelScheduled(rt, '스테이션 폐쇄');
        continue;
      }
      const p = this.policies.STATION_CLOSED;
      if (p === 'DIVERT') this.divert(rt, h.id);
      else if (p === 'RTH') this.returnHome(rt, '스테이션 폐쇄');
      else {
        const end = this.hazardEnd(h) ?? this.time + 60;
        this.startHold(rt, clone(d.position), Math.max(1, end - this.time), 'STATION', 'RESUME', h.id);
      }
    }
  }

  /** 매 스텝: 충돌·근접·침범·센서 탐지와 침입기 대응 */
  private safetyChecks() {
    const hz = this.config.hazards;
    const set = this.hazardSettings;
    const active = this.hazards.filter((h) => h.status === 'ACTIVE');
    for (const rt of this.runtimes) {
      const d = rt.drone;
      if (!AIRBORNE.has(d.phase)) continue;
      const p = d.position;

      // 기존 건물 (정상이라면 일어나지 않는다)
      for (const b of this.map.buildings) {
        if (p.z < b.heightM - 0.05 && distanceToPolygon(p.x, p.y, b.footprint) === 0) {
          this.crash(rt, `${b.name ?? b.id} 충돌`, undefined, { kind: 'BUILDING', buildingId: b.id });
          break;
        }
      }
      if (d.phase === 'FAILED') continue;

      for (const h of active) {
        if (isFailed(d)) break;
        const s = h.spec;
        if (s.kind === 'OBSTACLE') {
          if (insideObstacle(p, s)) {
            this.crash(rt, '미등록 장애물 충돌', h.id, { kind: 'OBSTACLE' });
            break;
          }
          if (!h.discovered && obstacleDistance(p, s, this.config.pathfinding.verticalClearanceM) < this.sensorRange()) {
            h.discovered = true;
            this.discoveredAt.set(h.id, obstacleDistance(p, s, Infinity));
            h.discoveredBy = d.id;
            const dist = obstacleDistance(p, s, Infinity);
            this.log('warn', `${d.id} 센서가 미등록 장애물 탐지 (거리 ${dist.toFixed(0)}m) → UTM 공유`, h.id, d.id);
            this.rebuildPlanner();
            this.respondToAirspaceHazard(h, null, d.id);
          }
        } else if (s.kind === 'TFR') {
          const key = `${d.id}|${h.id}`;
          if (insideTfr(p, s)) {
            if (!this.tfrInside.has(key)) {
              this.tfrInside.add(key);
              this.safety.tfrIncursions++;
              this.pushIncident({
                kind: 'TFR',
                title: `${d.id} 임시 비행금지구역 침범`,
                droneIds: [d.id],
                position: clone(p),
                cause: 'TFR_LATE',
                explanation: this.linkOk(rt) ? `${d.id} 가 발령 직후 구역 안에 있었거나 빠져나오는 중이었습니다.` : `${d.id} 가 통신 두절로 발령을 모른 채 들어갔습니다.`,
                factors: [],
                hazardId: h.id,
                drones: [this.droneContext(rt)],
              });
              this.log('bad', `${d.id} 임시 비행금지구역 침범`, h.id, d.id);
            }
          } else this.tfrInside.delete(key);
        } else if (s.kind === 'INTRUDER' && h.position) {
          const q = h.position;
          const rx = p.x - q.x;
          const ry = p.y - q.y;
          const rz = p.z - q.z;
          const dist = Math.hypot(rx, ry, rz);
          const key = `${d.id}|${h.id}`;
          if (dist < hz.collisionM) {
            this.crash(rt, '비협조 비행체와 충돌', h.id, { kind: 'INTRUDER' });
            break;
          }
          if (dist < hz.nearMissM) {
            if (!this.nearMissActive.has(key)) {
              this.nearMissActive.add(key);
              this.safety.nearMisses++;
              this.recordNearMiss(rt, h, dist);
              this.log('bad', `${d.id} 비협조 비행체와 근접 ${dist.toFixed(0)}m (NMAC)`, h.id, d.id);
            }
          } else this.nearMissActive.delete(key);

          const iv = intruderVelocity(s);
          const closing = rx * (d.velocity.x - iv.x) + ry * (d.velocity.y - iv.y) + rz * (d.velocity.z - iv.z) < 0;
          const m = rt.mission;
          if (m?.hold?.reason === 'INTRUDER' && m.hold.hazardId === h.id) {
            if (dist > set.intruderClearRangeM && !closing) {
              this.log('good', `${d.id} 침입기 멀어짐 → 비행 재개`, h.id, d.id);
              this.endHold(rt, 'RESUME');
            }
            continue;
          }
          const range = s.adsb && this.linkOk(rt) ? set.adsbAlertRangeM : this.sensorRange();
          if (dist < range && closing && m && !m.hold && this.policies.INTRUDER !== 'IGNORE') {
            const via = s.adsb && this.linkOk(rt) ? 'ADS-B 경보' : '센서 탐지';
            let point = clone(p);
            if (this.policies.INTRUDER === 'VERTICAL') {
              const min = this.config.pathfinding.minAltitudeM;
              const max = this.config.altitude.maxM;
              const up = p.z >= q.z;
              let z = p.z + (up ? hz.verticalAvoidM : -hz.verticalAvoidM);
              if (z > max || z < min) z = p.z + (up ? -hz.verticalAvoidM : hz.verticalAvoidM);
              point = { x: p.x, y: p.y, z: Math.min(max, Math.max(min, z)) };
            }
            this.log(
              'warn',
              `${d.id} ${via} (거리 ${dist.toFixed(0)}m) → ${this.policies.INTRUDER === 'VERTICAL' ? `고도 ${point.z.toFixed(0)}m 로 회피` : '제자리 정지'}`,
              h.id,
              d.id,
            );
            this.startHold(rt, point, hz.intruderMaxHoldSec, 'INTRUDER', 'RESUME', h.id);
          }
        }
      }

      // 침입기가 사라졌는데 대기 중이면 재개
      const m = rt.mission;
      if (m?.hold?.reason === 'INTRUDER') {
        const h = this.hazards.find((x) => x.id === m.hold!.hazardId);
        if (!h || h.status !== 'ACTIVE') this.endHold(rt, 'RESUME');
      }
    }
  }

  // ── 돌발 상황: 대응 동작 ──

  private startHold(rt: DroneRuntime, point: Vec3, durSec: number, reason: HoldReason, onEnd: Hold['onEnd'], hazardId?: string) {
    const m = rt.mission;
    const d = rt.drone;
    if (!m || !AIRBORNE.has(d.phase)) return;
    const resumePhase = m.hold ? m.hold.resumePhase : d.phase;
    const startStep = m.hold?.reason === reason ? m.hold.startStep : this.stepCount;
    m.hold = { point, untilStep: this.stepCount + Math.round(durSec / this.dt), startStep, reason, hazardId, onEnd, resumePhase };
    d.alert = holdLabel[reason];
    this.setPhase(rt, 'HOLD');
    if (reason !== 'TRAFFIC') this.safety.holds++;
    else this.tacticalHolds++;
    this.rereserve(rt, holdLabel[reason]);
  }

  private endHold(rt: DroneRuntime, onEnd: Hold['onEnd']) {
    const m = rt.mission;
    if (!m?.hold) return;
    const h = m.hold;
    m.hold = null;
    if (onEnd === 'RTH') {
      this.returnHome(rt, h.reason === 'LINK' ? '통신두절 지속' : h.reason === 'OBSTACLE' ? '장애물' : '대기 시간 초과');
      return;
    }
    if (rt.drone.alert === holdLabel[h.reason]) rt.drone.alert = rt.linkLostUntilStep !== null ? '통신두절' : null;
    this.rejoinPath(rt);
    this.setPhase(rt, h.resumePhase);
    this.rereserve(rt, '대기 끝');
  }

  /** 현재 위치에서 target 패드까지: [현재 → 순항 고도 → A* 경로 → 패드 상공] + 수직 하강 */
  private legsFrom(pos: Vec3, target: Vec3, alt: number): { legs: Leg[]; route: RouteInfo } | null {
    const start = { x: pos.x, y: pos.y, z: alt };
    const plan = this.planner.plan(start, { x: target.x, y: target.y, z: alt }, { allowBlockedStart: true });
    if (!plan.ok) return null;
    const cruise: Vec3[] = [clone(pos)];
    if (Math.abs(pos.z - alt) > 0.5) cruise.push(start);
    cruise.push(...plan.path.slice(1));
    if (cruise.length < 2) cruise.push({ x: target.x, y: target.y, z: alt });
    const above = cruise[cruise.length - 1];
    return {
      legs: [
        { kind: 'CRUISE', waypoints: cruise },
        { kind: 'DESCEND', waypoints: [clone(above), clone(target)] },
      ],
      route: routeInfo(plan),
    };
  }

  /** 고도를 경로 탐색 고도층에 맞춘다 */
  private snapAlt(z: number): number {
    const pf = this.config.pathfinding;
    const k = Math.round((z - pf.minAltitudeM) / pf.layerHeightM);
    return Math.min(this.config.altitude.maxM, Math.max(pf.minAltitudeM, pf.minAltitudeM + k * pf.layerHeightM));
  }

  /** 경로를 바꾸기 전: 아직 안 간 원래 경로를 잠시 보여 주도록 남긴다 */
  private keepGhost(rt: DroneRuntime) {
    const d = rt.drone;
    if (d.path.length < 2) return;
    d.ghostPath = [clone(d.position), ...d.path.slice(Math.max(1, d.pathIndex)).map(clone)];
    d.ghostUntil = this.time + GHOST_SEC;
  }

  private setOutLegs(rt: DroneRuntime, legs: Leg[], route: RouteInfo) {
    this.keepGhost(rt);
    const m = rt.mission!;
    const f = flattenLegs(legs);
    m.legs.out = legs;
    m.outPath = f.path;
    m.outOffsets = f.offsets;
    m.outRoute = route;
    m.progress = { ...m.progress, stage: 'OUTBOUND', legIndex: 0, wpIndex: 1 };
    rt.drone.path = f.path;
    rt.drone.pathIndex = 1;
    rt.drone.route = route;
  }

  private setBackLegs(rt: DroneRuntime, legs: Leg[], route: RouteInfo, startNow: boolean) {
    const m = rt.mission!;
    const f = flattenLegs(legs);
    m.legs.back = legs;
    m.backPath = f.path;
    m.backOffsets = f.offsets;
    m.backRoute = route;
    if (startNow) {
      this.keepGhost(rt);
      m.progress = { ...m.progress, stage: 'RETURN', legIndex: 0, wpIndex: 1 };
      rt.drone.path = f.path;
      rt.drone.pathIndex = 1;
      rt.drone.route = route;
    }
  }

  /** 하역 중·편도 중: 앞으로 쓸 복귀 경로만 새 공역으로 다시 계획 */
  private replanBack(rt: DroneRuntime) {
    const m = rt.mission!;
    const pad = this.pads.get(m.stationId)![m.padIndex];
    const r = this.legsFrom(pad, m.dockPad, m.backAlt);
    if (!r) return;
    // legsFrom 은 [현재 → 순항] 을 CRUISE 로 만들므로, 패드에서 출발하는 복귀는 앞부분을 TAKEOFF 로 나눈다
    const [cruise, descend] = r.legs;
    const top = cruise.waypoints[1];
    const legs: Leg[] = [
      { kind: 'TAKEOFF', waypoints: [clone(pad), clone(top)] },
      { kind: 'CRUISE', waypoints: cruise.waypoints.slice(1) },
      descend,
    ];
    if (legs[1].waypoints.length < 2) legs.splice(1, 1);
    this.setBackLegs(rt, legs, r.route, false);
    this.rereserve(rt, '복귀 경로 다시 계획');
  }

  private reroute(rt: DroneRuntime, why: string, hazardId?: string) {
    const m = rt.mission;
    const d = rt.drone;
    if (!m) return;
    if (m.hold) m.hold = null;
    const stage = m.progress.stage;
    if (stage === 'OUTBOUND') {
      const pad = this.pads.get(m.stationId)![m.padIndex];
      const r = this.legsFrom(d.position, pad, m.outAlt);
      if (!r) {
        this.log('bad', `${d.id} 우회 경로 없음 → 복귀`, hazardId, d.id);
        this.returnHome(rt, why);
        return;
      }
      this.setOutLegs(rt, r.legs, r.route);
      this.setPhase(rt, 'CRUISE');
      this.replanBack(rt);
    } else if (stage === 'RETURN') {
      const target = m.emergencyPad ?? m.dockPad;
      const r = this.legsFrom(d.position, target, m.emergencyPad ? this.snapAlt(d.position.z) : m.backAlt);
      if (!r) {
        this.log('bad', `${d.id} 복귀 우회 경로 없음 → 비상착륙`, hazardId, d.id);
        this.emergencyLandNearest(rt, why);
        return;
      }
      this.setBackLegs(rt, r.legs, r.route, true);
      this.setPhase(rt, 'RETURN');
    } else return;
    d.alert = `재경로: ${why}`;
    this.safety.reroutes++;
    this.log('good', `${d.id} ${why} → 재경로 (${r0(d.route?.lengthM)}m)`, hazardId, d.id);
    this.rereserve(rt, `재경로: ${why}`);
  }

  private returnHome(rt: DroneRuntime, why: string) {
    const m = rt.mission;
    const d = rt.drone;
    if (!m) return;
    m.hold = null;
    const wasOutbound = m.progress.stage === 'OUTBOUND';
    const r = this.legsFrom(d.position, m.dockPad, m.backAlt);
    if (!r) {
      this.log('bad', `${d.id} 복귀 경로 없음 → 비상착륙`, undefined, d.id);
      this.emergencyLandNearest(rt, why);
      return;
    }
    if (wasOutbound) this.requeueOrder(rt, `${why}로 복귀`);
    m.emergencyPad = null;
    this.setBackLegs(rt, r.legs, r.route, true);
    this.releaseBusy(d.id);
    d.alert = `복귀: ${why}`;
    this.setPhase(rt, 'RETURN');
    this.safety.returns++;
    this.log('warn', `${d.id} ${why} → 도크 복귀 (${r0(r.route.lengthM)}m)`, undefined, d.id);
    this.rereserve(rt, `복귀: ${why}`);
  }

  /** 비상착륙한 드론을 직원이 회수: 패드를 비우고 홈 도크 격납고로 옮겨 배터리를 간다 */
  private recover(rt: DroneRuntime) {
    const d = rt.drone;
    rt.recoverAt = null;
    this.unlockAll(d.id);
    d.position = clone(rt.slot);
    d.velocity = { x: 0, y: 0, z: 0 };
    d.alert = null;
    d.swapUntil = this.time + this.config.drone.batterySwapSec;
    rt.idleSinceStep = this.stepCount;
    this.setPhase(rt, 'IDLE');
    this.log('info', `${d.id} 회수 완료 — 패드를 비우고 격납고로`, undefined, d.id);
  }

  /**
   * 가장 가까운 패드(도크·열린 스테이션)에 비상착륙.
   * 다른 드론이 잡고 있는 패드는 거리에 벌점을 줘서 뒤로 미룬다 (서 있는 드론이 언제 비킬지 모른다).
   * avoid 를 주면 그 패드는 빼고 고른다 (기다리다 다른 곳으로 바꿀 때).
   */
  private emergencyLandNearest(rt: DroneRuntime, why: string, avoid?: Vec3) {
    const m = rt.mission;
    const d = rt.drone;
    if (!m) return;
    m.hold = null;
    const candidates: Vec3[] = [];
    for (const pads of this.dockPads.values()) candidates.push(...pads);
    for (const [sid, pads] of this.pads) if (!this.closedStations.has(sid) && !this.balconyTargets.has(sid)) candidates.push(...pads);
    const avoidKey = avoid ? this.padKey(avoid) : null;
    const usable = candidates.filter((p) => this.padKey(p) !== avoidKey);
    const cost = (p: Vec3) => {
      const owner = this.padLock.get(this.padKey(p));
      return Math.hypot(p.x - d.position.x, p.y - d.position.y) + (owner && owner !== d.id ? EMERGENCY_TAKEN_PENALTY_M : 0);
    };
    candidates.length = 0;
    candidates.push(...usable.sort((a, b) => cost(a) - cost(b)));
    const alt = this.snapAlt(d.position.z);
    for (const pad of candidates) {
      const r = this.legsFrom(d.position, pad, alt);
      if (!r) continue;
      if (m.progress.stage === 'OUTBOUND' && m.orderId) this.failOrder(m.orderId, `${why} 비상착륙`);
      m.orderId = null;
      d.orderId = null;
      m.emergencyPad = pad;
      this.setBackLegs(rt, r.legs, r.route, true);
      this.releaseBusy(d.id);
      d.alert = '비상착륙 이동';
      this.setPhase(rt, 'RETURN');
      this.safety.emergencyLandings++;
      this.log('warn', `${d.id} ${why} → 가장 가까운 패드로 비상착륙 (${r0(r.route.lengthM)}m)`, undefined, d.id);
      this.rereserve(rt, `비상착륙: ${why}`);
      return;
    }
    this.crash(rt, `${why} (착륙지 없음)`, undefined, { kind: 'NO_SITE' });
  }

  private divert(rt: DroneRuntime, hazardId: string) {
    const m = rt.mission!;
    const d = rt.drone;
    const open = this.map.stations
      .filter((s) => s.id !== m.stationId && !this.closedStations.has(s.id))
      .sort((a, b) => dist2(a.position, d.position) - dist2(b.position, d.position));
    for (const st of open) {
      const pads = this.pads.get(st.id)!;
      // 지금부터 5분 동안 덜 붐비는 패드
      const load = (i: number) => (this.padBusy.get(`${st.id}#${i}`) ?? []).filter((b) => b.to >= this.stepCount).length;
      const padIndex = [...pads.keys()].sort((a, b) => load(a) - load(b))[0];
      const r = this.legsFrom(d.position, pads[padIndex], m.outAlt);
      if (!r) continue;
      const from = this.stationName(m.stationId);
      m.stationId = st.id;
      m.padIndex = padIndex;
      if (m.orderId) {
        const o = this.ordersById.get(m.orderId);
        if (o) o.stationId = st.id;
      }
      m.hold = null;
      this.setOutLegs(rt, r.legs, r.route);
      this.setPhase(rt, 'CRUISE');
      this.replanBack(rt);
      d.alert = `전환: ${st.name ?? st.id}`;
      this.safety.diverts++;
      this.log('good', `${d.id} ${from} 폐쇄 → ${st.name ?? st.id}로 전환`, hazardId, d.id);
      this.rereserve(rt, '스테이션 전환');
      return;
    }
    const h = this.hazards.find((x) => x.id === hazardId);
    const end = h ? (this.hazardEnd(h) ?? this.time + 60) : this.time + 60;
    this.log('warn', `${d.id} 전환할 스테이션 없음 → 상공 대기`, hazardId, d.id);
    this.startHold(rt, clone(d.position), Math.max(1, end - this.time), 'STATION', 'RESUME', hazardId);
  }

  private crash(rt: DroneRuntime, why: string, hazardId?: string, detail?: CrashDetail) {
    const d = rt.drone;
    this.recordCrash(rt, why, hazardId, detail);
    this.unlockAll(d.id);
    const m = rt.mission;
    if (m?.orderId && m.progress.stage === 'OUTBOUND') this.failOrder(m.orderId, `${d.id} 추락`);
    rt.mission = null;
    this.table.release(d.id, 0);
    this.releaseBusy(d.id);
    d.velocity = { x: 0, y: 0, z: 0 };
    d.position = { ...d.position, z: this.groundHeight(d.position) };
    d.path = [];
    d.route = null;
    d.orderId = null;
    d.departAt = null;
    d.payloadKg = 0;
    d.alert = `추락: ${why}`;
    this.setPhase(rt, 'FAILED');
    this.safety.crashes++;
    this.log('bad', `${d.id} 추락 — ${why}`, hazardId, d.id);
  }

  private groundHeight(p: Vec3): number {
    let z = 0;
    for (const b of this.map.buildings) if (distanceToPolygon(p.x, p.y, b.footprint) === 0) z = Math.max(z, b.heightM);
    for (const h of this.hazards) {
      if (h.status === 'ACTIVE' && h.spec.kind === 'OBSTACLE' && insideObstacle({ ...p, z: 0 }, h.spec)) z = Math.max(z, h.spec.heightM);
    }
    return Math.min(p.z, z);
  }

  private cancelScheduled(rt: DroneRuntime, why: string) {
    const d = rt.drone;
    this.unlockAll(d.id);
    this.requeueOrder(rt, why);
    rt.mission = null;
    this.table.release(d.id, 0);
    this.releaseBusy(d.id);
    d.departAt = null;
    d.payloadKg = 0;
    d.cruiseAltM = null;
    d.path = [];
    d.route = null;
    // 적재 중이었다면 패드에서 격납고로 돌아간다
    d.position = clone(rt.slot);
    this.log('info', `${d.id} 출발 취소 (${why}) — 주문 재배정`, undefined, d.id);
  }

  private requeueOrder(rt: DroneRuntime, why: string) {
    const m = rt.mission;
    if (!m?.orderId) return;
    const o = this.ordersById.get(m.orderId);
    m.orderId = null;
    rt.drone.orderId = null;
    // 이미 스테이션에 내려놓은 주문은 배송원이 맡는다
    if (!o || o.status === 'DELIVERED' || o.t.landed !== undefined) return;
    o.status = 'WAITING_DRONE';
    o.droneId = null;
    delete o.t.assigned;
    delete o.t.takeoff;
    this.queue.unshift(o.id);
    this.retryAt.delete(o.id);
    this.safety.ordersRequeued++;
    this.log('info', `주문 ${o.id} 재배정 대기 (${why})`);
  }

  private failOrder(orderId: string, why: string) {
    const o = this.ordersById.get(orderId);
    if (!o || o.status === 'DELIVERED' || o.status === 'FAILED' || o.t.landed !== undefined) return;
    o.status = 'FAILED';
    this.safety.ordersFailed++;
    this.log('bad', `주문 ${o.id} 배송 실패 (${why})`);
  }

  /** 경로·대기가 바뀐 드론의 남은 예약을 지우고 새 예측으로 다시 잡는다 (비상 우선: 충돌 확인 생략) */
  private rereserve(rt: DroneRuntime, reason: string) {
    const m = rt.mission;
    const d = rt.drone;
    if (!m) return;
    this.table.release(d.id, Math.floor(this.stepCount / this.stepsPerSlot));
    this.releaseBusy(d.id);
    let pred;
    try {
      pred = predictRemaining(
        m.legs,
        m.progress,
        d,
        this.stepCount,
        this.limits,
        this.dt,
        this.stepsPerSlot,
        this.table,
        m.hold,
        this.meanWindSampler(),
        this.windBuffer(),
      );
    } catch {
      return;
    }
    this.table.reserve(d.id, pred.baseSlot, pred.footprint);
    m.track = pred.track;
    m.trackStartStep = pred.trackStartStep;
    m.plannedDepartStep = m.legs.departStep;
    m.replan = { reason, step: this.stepCount };
    if (!m.emergencyPad && pred.returnStartStep !== null) {
      this.addBusy(this.targetPadKey(m.stationId, m.padIndex), pred.outDescendStep ?? this.stepCount, pred.returnStartStep + this.clearSteps(m.stationId, m.backAlt) + this.liftSteps, d.id);
    }
    this.addBusy(m.dockPadKey, pred.backDescendStep ?? this.stepCount, pred.doneStep + this.stepsPerSlot, d.id);
  }

  // ── 주문·배정 ──

  private nextArrivalSteps(perMin: number): number {
    return Math.max(1, Math.round(this.rng.exp(60 / perMin) / this.dt));
  }

  private createOrder(storeId?: string, destBuildingId?: string, householdId?: string): DispatchResult {
    const store = storeId ? this.map.stores.find((s) => s.id === storeId) : this.rng.pick(this.map.stores);
    if (!store) return { ok: false, reason: `없는 가게: ${storeId}` };
    const picked = householdId ? findHousehold(this.map, this.config, householdId) : undefined;
    if (householdId && !picked) return { ok: false, reason: `없는 집: ${householdId}` };
    const apartments = this.map.buildings.filter((b) => b.kind === 'APARTMENT');
    const want = picked?.buildingId ?? destBuildingId;
    const dest = want ? apartments.find((b) => b.id === want) : this.rng.pick(apartments);
    if (!dest) return { ok: false, reason: `없는 아파트 동: ${destBuildingId}` };
    const station = this.map.stations.find((s) => s.servesBuildingIds.includes(dest.id));
    if (!station) return { ok: false, reason: `${dest.id} 를 담당하는 스테이션이 없습니다` };

    const { weightMinKg, weightMaxKg } = this.config.orders;
    const id = `O${String(++this.orderSeq).padStart(4, '0')}`;
    const order: Order = {
      id,
      storeId: store.id,
      stationId: station.id,
      destBuildingId: dest.id,
      weightKg: Math.round(this.rng.range(weightMinKg, weightMaxKg) * 10) / 10,
      mode: 'DRONE',
      status: 'KITCHEN_QUEUE',
      droneId: null,
      t: { created: this.time },
    };
    // 주문한 집: 지정하지 않았으면 그 동의 아무 집. 그 집에 도크가 달려 있으면(보급률) 발코니로 바로
    const list = householdsOf(this.map, this.config, dest.id);
    const hh = picked ?? list[this.bRng.int(list.length)];
    const docked = !!hh && hasDock(hh, this.balconyShare!);
    if (hh) order.household = { id: hh.id, floor: hh.floor, unit: hh.unit, label: hh.label, hasDock: docked };
    const dock = docked ? hh!.dock : null;
    if (dock) {
      order.dropoff = 'BALCONY';
      order.balcony = dock;
      const tid = `bal:${id}`;
      this.balconyTargets.set(tid, dock);
      this.stations.set(tid, { id: tid, name: `${hh!.label} 발코니`, position: dock.approach, pads: 1, couriers: 0, servesBuildingIds: [] });
      this.pads.set(tid, [dock.approach]);
    } else order.dropoff = 'STATION';
    this.orders.push(order);
    this.ordersById.set(id, order);
    // 주방 → 포장 → 직원 운반을 거쳐 도크에 도착하면 드론 배정 대기열에 들어간다
    this.kitchenByStore.get(store.id)!.queue.push(id);
    return { ok: true, orderId: id };
  }

  private runDispatcher() {
    this.dispatchOrders();
    if (this.fleetMode === 'THRU_SHARED' && !this.isSuspended()) this.rebalance();
  }

  private dispatchOrders() {
    if (this.queue.length === 0) return;
    if (this.isSuspended()) {
      // 운항 중단: 새 출발은 없고, 도크에서 오래 기다린 주문은 라이더로
      this.queue = this.queue.filter((id) => {
        const o = this.ordersById.get(id)!;
        if (this.time - (o.t.atDock ?? o.t.created) < this.config.rider.fallbackAfterSec) return true;
        this.toRider(o, '운항 중단 장기화');
        return false;
      });
      return;
    }
    const remaining: string[] = [];
    // 바람 속 동시 임무 제한: 공중·패드 주변 혼잡을 줄인다
    const tr = this.config.traffic;
    const cap = tr.windFlightCap !== null && this.weather!.windMeanMs >= tr.windFlightCapFromMs ? tr.windFlightCap : Infinity;
    let flying = cap === Infinity ? 0 : this.runtimes.filter((r) => r.mission).length;
    for (const orderId of this.queue) {
      const o = this.ordersById.get(orderId)!;
      if (flying >= cap) {
        remaining.push(orderId);
        continue;
      }
      if ((this.retryAt.get(orderId) ?? 0) > this.stepCount) {
        remaining.push(orderId);
        continue;
      }
      if (o.dropoff === 'BALCONY' && this.balconyTooWindy(o.balcony!)) {
        // 벽 옆 진입은 바람에 약하다: 이 주문은 스테이션으로
        o.dropoff = 'STATION';
        this.balconyFallbacks++;
        this.log('info', `주문 ${o.id}: 발코니 진입점 바람이 기준을 넘어 ${this.stationName(o.stationId)} 배송으로 전환`);
      }
      const target = o.dropoff === 'BALCONY' ? `bal:${o.id}` : o.stationId;
      if (target === o.stationId && this.closedStations.has(o.stationId)) {
        const alt = this.policies.STATION_CLOSED === 'DIVERT' ? this.nearestOpenStation(o.stationId) : null;
        if (!alt) {
          remaining.push(orderId);
          continue;
        }
        this.log('info', `주문 ${o.id}: ${this.stationName(o.stationId)} 폐쇄 → ${alt.name ?? alt.id}로 배정`);
        o.stationId = alt.id;
      }
      const dockId = this.kitchenByStore.get(o.storeId)!.dockId;
      const candidates = this.runtimes
        .filter((r) => !r.mission && r.drone.phase === 'IDLE' && r.drone.swapUntil === null && !r.drone.grounded && r.drone.homeDockId === dockId)
        // 전속 드론을 먼저 쓴다 (지원 나온 공유 드론은 할 일이 없어야 빨리 돌아갈 수 있다)
        .sort((a, b) => Number(a.drone.role === 'SHARED') - Number(b.drone.role === 'SHARED') || b.drone.battery - a.drone.battery);
      let assigned = false;
      let routedAway = false;
      for (const rt of candidates) {
        const res = this.schedule(rt, o.dropoff === 'BALCONY' ? `bal:${o.id}` : o.stationId, o.id, o.weightKg);
        if (res.ok) {
          o.droneId = rt.drone.id;
          o.t.assigned = this.time;
          if (rt.drone.role === 'SHARED') {
            o.sharedDrone = true;
            this.fleetStats.sharedOrders++;
          }
          assigned = true;
          flying++;
          break;
        }
        if (res.reason === 'battery') {
          // 이 임무를 하기엔 배터리가 부족하다: 교체하고 다음 드론을 본다
          rt.drone.swapUntil = this.time + this.config.drone.batterySwapSec;
          continue;
        }
        if (res.reason === 'weather') {
          // 모든 경로가 기체 한계를 넘는다: 땅에서 기다리고, 오래가면 라이더로 (운항 중단과 같은 기준)
          const since = this.weatherWaitSince.get(orderId) ?? this.time;
          if (!this.weatherWaitSince.has(orderId)) this.log('warn', `주문 ${o.id}: ${res.detail} — 지상 대기`);
          this.weatherWaitSince.set(orderId, since);
          if (this.time - since >= this.config.rider.fallbackAfterSec) {
            this.weatherWaitSince.delete(orderId);
            this.toRider(o, '바람이 기체 한계를 넘음');
            routedAway = true;
            break;
          }
        }
        if (res.reason === 'route' && o.dropoff === 'BALCONY') {
          // 발코니 진입점까지 길이 없다 (주변 건물 등): 지도 형태로 정해지므로 다시 시도해도 같다 → 스테이션으로
          o.dropoff = 'STATION';
          this.balconyUnreachable++;
          this.log('warn', `주문 ${o.id}: ${o.household?.label ?? ''} 발코니까지 경로가 없어 ${this.stationName(o.stationId)} 배송으로 전환`);
          break;
        }
        if (res.reason === 'route') {
          // 스테이션까지도 길이 없다 (비행금지구역 등): 오래가면 라이더로
          const since = this.noRouteSince.get(orderId) ?? this.time;
          this.noRouteSince.set(orderId, since);
          if (this.time - since >= this.config.rider.noRouteAfterSec) {
            this.noRouteSince.delete(orderId);
            this.toRider(o, `${this.stationName(o.stationId)}까지 경로 없음`);
            routedAway = true;
            break;
          }
        }
        // 교통 혼잡이나 경로 문제는 같은 도크의 다른 드론도 거의 같으므로 잠시 후 다시 시도
        this.retryAt.set(orderId, this.stepCount + Math.round(this.config.traffic.retryAfterSec / this.dt));
        break;
      }
      if (assigned) {
        this.retryAt.delete(orderId);
        this.noRouteSince.delete(orderId);
        this.weatherWaitSince.delete(orderId);
      } else if (!routedAway) remaining.push(orderId);
    }
    this.queue = remaining;
  }

  // ── 퍼스트 마일: 주방·포장·운반 ──

  private fmSteps(sec: number): number {
    return Math.max(1, Math.round((sec * this.firstMileScale!) / this.dt));
  }

  private processKitchens(step: number) {
    for (const k of this.kitchens) {
      const prof = kitchenProfile(this.config, k.storeId);
      // 조리 완료 → 포장 대기
      k.cooking = k.cooking.filter((job) => {
        if (step < job.doneStep) return true;
        const o = this.ordersById.get(job.orderId)!;
        o.status = 'PACKING';
        o.t.cookDone = this.time;
        k.packQueue.push(job.orderId);
        return false;
      });
      // 화구가 비면 다음 주문 조리 시작
      while (k.cooking.length < prof.maxCooking && k.queue.length) {
        const id = k.queue.shift()!;
        const o = this.ordersById.get(id)!;
        o.status = 'COOKING';
        o.t.cookStart = this.time;
        k.cooking.push({ orderId: id, startStep: step, doneStep: step + this.fmSteps(this.rng.range(prof.cookMinSec, prof.cookMaxSec)) });
      }
      // 포장 완료 → 운반 대기
      k.packing = k.packing.filter((job) => {
        if (step < job.doneStep) return true;
        const o = this.ordersById.get(job.orderId)!;
        if (o.forceRider) {
          o.t.packDone = this.time;
          this.toRider(o, '관제 지시');
          return false;
        }
        o.status = 'READY';
        o.t.packDone = this.time;
        k.ready.push(job.orderId);
        return false;
      });
      while (k.packing.length < prof.packers && k.packQueue.length) {
        const id = k.packQueue.shift()!;
        this.ordersById.get(id)!.t.packStart = this.time;
        k.packing.push({ orderId: id, startStep: step, doneStep: step + this.fmSteps(this.rng.range(prof.packMinSec, prof.packMaxSec)) });
      }
    }

    for (const r of this.runners) {
      const k = this.kitchenByStore.get(r.storeId)!;
      const lift = r.kind === 'LIFT';
      const walk = lift ? this.config.kitchen.thruLiftSec : this.map.stores.find((x) => x.id === r.storeId)!.walkToDockSec;
      if (r.phase === 'IDLE' && k.ready.length && !this.isSuspended()) {
        r.orderIds = k.ready.splice(0, lift ? this.config.kitchen.thruLiftCapacity : kitchenProfile(this.config, r.storeId).runnerCapacity);
        r.phase = 'TO_DOCK';
        r.startStep = step;
        r.endStep = step + this.fmSteps(walk);
        for (const id of r.orderIds) {
          const o = this.ordersById.get(id)!;
          o.status = 'TO_DOCK';
          o.t.pickedUp = this.time;
        }
      } else if (r.phase === 'TO_DOCK' && step >= r.endStep) {
        // 도크 선반에 내려놓고 배정 대기열로
        for (const id of r.orderIds) {
          const o = this.ordersById.get(id)!;
          o.t.atDock = this.time;
          if (o.forceRider) {
            this.toRider(o, '관제 지시');
            continue;
          }
          o.status = 'WAITING_DRONE';
          // 우선 배송은 대기열 맨 앞으로
          if (o.priority) this.queue.unshift(id);
          else this.queue.push(id);
        }
        r.orderIds = [];
        r.phase = 'BACK';
        r.startStep = step;
        r.endStep = step + this.fmSteps(walk);
      } else if (r.phase === 'BACK' && step >= r.endStep) {
        r.phase = 'IDLE';
      }
    }
  }

  // ── 라스트 마일: 스테이션 → 문 앞 ──

  /** 배율과 무관한 실제 시간 (라스트 마일은 공정 시간 배율을 적용하지 않는다) */
  private realSteps(sec: number): number {
    return Math.max(1, Math.round(sec / this.dt));
  }

  private processCouriers(step: number) {
    const lm = this.config.lastMile;
    for (const c of this.couriers) {
      if (c.phase === 'IDLE') {
        const q = this.stationQueueById.get(c.stationId);
        if (!q) continue;
        const batch = takeBatch(q.queue, (id) => this.ordersById.get(id)!.destBuildingId, lm.batchMax);
        if (!batch) continue;
        const station = this.map.stations.find((s) => s.id === c.stationId)!;
        const b = this.map.buildings.find((x) => x.id === batch.buildingId);
        const floors = b ? floorsOf(this.config, b) : 1;
        // 묶음에서 가장 높은 층까지 올라간다
        let top = 1;
        // 주문한 집의 층까지 (집 정보가 없는 주문은 아무 층)
        for (const oid of batch.orderIds) {
          const r = 1 + Math.floor(this.lmRng.next() * floors);
          top = Math.max(top, this.ordersById.get(oid)!.household?.floor ?? r);
        }
        c.orderIds = batch.orderIds;
        c.buildingId = batch.buildingId;
        c.floor = top;
        c.phase = 'TO_DOOR';
        c.startStep = step;
        c.endStep = step + this.realSteps(walkSec(this.config, courierPath(this.map, station, batch.buildingId)));
        for (const id of c.orderIds) {
          const o = this.ordersById.get(id)!;
          o.status = 'LAST_MILE';
          o.t.courierPickup = this.time;
        }
      } else if (c.phase === 'TO_DOOR' && step >= c.endStep) {
        const t = inBuildingSec(this.config, c.floor, c.orderIds.length, this.lmRng.range(lm.elevatorWaitMinSec, lm.elevatorWaitMaxSec));
        c.phase = 'IN_BUILDING';
        c.startStep = step;
        c.deliverStep = step + this.realSteps(t.deliver);
        c.endStep = step + this.realSteps(t.total);
      } else if (c.phase === 'IN_BUILDING') {
        if (c.orderIds.length && step >= c.deliverStep) {
          for (const id of c.orderIds) {
            const o = this.ordersById.get(id)!;
            o.status = 'DELIVERED';
            o.t.delivered = this.time;
            this.emit({ type: 'ORDER_DELIVERED', orderId: o.id });
          }
          c.orderIds = [];
        }
        if (step >= c.endStep) {
          const station = this.map.stations.find((s) => s.id === c.stationId)!;
          c.phase = 'BACK';
          c.startStep = step;
          c.endStep = step + this.realSteps(walkSec(this.config, courierPath(this.map, station, c.buildingId!)));
        }
      } else if (c.phase === 'BACK' && step >= c.endStep) {
        c.phase = 'IDLE';
        c.buildingId = null;
      }
    }
  }

  /** 양보 대기 중인 드론 근처(이격 + 여유 + 3m)에 아직 다가오는 드론이 있는지 */
  private trafficStillNear(rt: DroneRuntime): boolean {
    const t = this.config.traffic;
    const r = t.minSeparationM + t.tacticalExtraM + 3;
    const me = rt.drone;
    return this.runtimes.some((o) => {
      if (o === rt || !o.mission || !this.flying(o)) return false;
      const q = o.drone;
      const rx = q.position.x - me.position.x;
      const ry = q.position.y - me.position.y;
      const rz = q.position.z - me.position.z;
      const d = Math.hypot(rx, ry, rz);
      if (d > r) return false;
      // 상대도 멈춰 있으면 기다려도 풀리지 않는다 (서로 기다리기 방지): 비켜 서기가 맡는다
      const closing = rx * (q.velocity.x - me.velocity.x) + ry * (q.velocity.y - me.velocity.y) + rz * (q.velocity.z - me.velocity.z) < 0;
      return !o.mission.hold && closing;
    });
  }

  /** 근접 회피를 쓰는 바람인지 */
  private windy(): boolean {
    return this.config.traffic.tacticalExtraM >= 0 && this.weather!.windMeanMs > 0.5;
  }

  /** 이 지점에서 수직으로 올라가는 기둥(최소 이격 + 여유 안)에 다른 드론이 떠 있는지 */
  private columnBusy(rt: DroneRuntime, p: Vec3): boolean {
    const r = this.config.traffic.minSeparationM + this.config.traffic.tacticalExtraM;
    return this.runtimes.some((o) => {
      if (o === rt || !o.mission || !this.flying(o)) return false;
      // 이 패드에 내리려고 옆에 비켜 기다리는 드론은 우리가 떠나기를 기다린다 (막으면 서로 기다린다)
      const q = o.drone.position;
      const inColumn = q.z > p.z - 5 && Math.hypot(q.x - p.x, q.y - p.y) < r;
      // 이 패드를 기다리는 드론은 대기 자리(기둥 밖)로 비키는 중이라 빼 준다. 단, 보호를 켜면 아직 기둥 안에 있는 동안은 기다린다
      if (o.mission.padWait && o.mission.padWaitKey === this.padKey(p)) return this.config.traffic.padApproachGuard && inColumn;
      return inColumn;
    });
  }

  /**
   * me 가 pri 의 진행 경로(다음 웨이포인트 방향 직선)에서 지금 있는 쪽으로 gap 만큼 떨어지는 지점. 건물 여유 안이면 null (제자리)
   */
  private stepAsideFrom(me: Drone, pri: Drone, gap: number): Vec3 | null {
    const next = pri.path[Math.min(pri.pathIndex, pri.path.length - 1)];
    let dx = next ? next.x - pri.position.x : 0;
    let dy = next ? next.y - pri.position.y : 0;
    let l = Math.hypot(dx, dy);
    if (l < 1) {
      dx = me.position.x - pri.position.x;
      dy = me.position.y - pri.position.y;
      l = Math.hypot(dx, dy) || 1;
      // 이미 gap 이상 떨어져 있으면 움직이지 않는다 — 상대 기준 gap 위치로 보내면 멀리 있던 드론을 상대 쪽으로 끌어당긴다
      // (예: 패드에서 수직 상승 중인 드론에게 길을 줄 때 70m 밖 드론이 패드 옆 24m 지점으로 날아가 부딪힘, 시드 11)
      if (Math.hypot(dx, dy) >= gap) return null;
      // 진행 방향을 모르면 상대에게서 곧장 멀어진다
      const np = { x: pri.position.x + (dx / l) * gap, y: pri.position.y + (dy / l) * gap, z: me.position.z };
      return this.clearOfBuildings(np) ? np : null;
    }
    const ux = dx / l;
    const uy = dy / l;
    const rx = me.position.x - pri.position.x;
    const ry = me.position.y - pri.position.y;
    const along = rx * ux + ry * uy;
    let lx = rx - along * ux;
    let ly = ry - along * uy;
    const lat = Math.hypot(lx, ly);
    if (lat >= gap) return null;
    if (lat < 0.5) {
      lx = -uy;
      ly = ux;
    } else {
      lx /= lat;
      ly /= lat;
    }
    // 반대쪽으로는 가지 않는다: 길을 받은 드론의 경로를 가로질러 그 옆을 지나가게 된다
    const sameSide = { x: me.position.x + lx * (gap - lat), y: me.position.y + ly * (gap - lat), z: me.position.z };
    return this.clearOfBuildings(sameSide) ? sameSide : null;
  }

  /** 패드 위 하강 기둥(이격 반경 안, 패드 높이 ~ 내 고도 + 5m)에 다른 드론이 떠 있는지 */
  private descentColumnBusy(rt: DroneRuntime, pad: Vec3): boolean {
    const r = this.config.traffic.minSeparationM + this.config.traffic.tacticalExtraM;
    const top = rt.drone.position.z + 5;
    return this.runtimes.some((o) => {
      if (o === rt || !o.mission || !this.flying(o)) return false;
      const q = o.drone.position;
      return q.z < top && q.z > pad.z - 1 && Math.hypot(q.x - pad.x, q.y - pad.y) < r;
    });
  }

  // ── 배달앱 연동·관제 ──

  private platformSnapshot() {
    return { on: this.feed.on, peakPerMin: this.feed.peakPerMin, startHour: this.feed.startHour, ratePerMin: this.feed.on ? this.feedRate() : 0, received: this.feed.received };
  }

  /** 지금 시각의 주문 유입률 (분당): 피크 × 시간대별 수요 */
  private feedRate(): number {
    return this.feed.peakPerMin * demandFactor(this.feed.startHour + this.time / 3600);
  }

  private feedArrivalSteps(): number {
    const r = this.feedRate();
    // 새벽처럼 거의 안 들어오는 시간에는 1분마다 다시 본다
    if (r < 0.02) return Math.round(60 / this.dt);
    return Math.max(1, Math.round(this.feedRng.exp(60 / r) / this.dt));
  }

  /** 배달앱 주문 1건: 아무 동의 아무 집, 아무 가게 */
  private platformOrder() {
    const apts = this.map.buildings.filter((b) => b.kind === 'APARTMENT');
    if (!apts.length) return;
    // 집이 많은 동일수록 주문도 많다
    const lists = apts.map((b) => householdsOf(this.map, this.config, b.id));
    const total = lists.reduce((a, l) => a + l.length, 0);
    let k = this.feedRng.int(Math.max(1, total));
    let hh = lists[0][0];
    for (const l of lists) {
      if (k < l.length) {
        hh = l[k];
        break;
      }
      k -= l.length;
    }
    const store = this.map.stores[this.feedRng.int(this.map.stores.length)];
    const r = this.createOrder(store.id, undefined, hh?.id);
    if (!r.ok || !r.orderId) return;
    const o = this.ordersById.get(r.orderId)!;
    o.platform = makePlatformInfo(this.feedRng, store.id, this.time, ++this.feed.received);
  }

  private droneCommand(droneId: string, action: 'HOLD' | 'RESUME' | 'RTH' | 'GROUND' | 'UNGROUND'): DispatchResult {
    const rt = this.byId.get(droneId);
    if (!rt) return { ok: false, reason: `없는 드론: ${droneId}` };
    const d = rt.drone;
    if (d.phase === 'FAILED') return { ok: false, reason: `${d.id} 는 운용 불가 상태입니다` };
    const m = rt.mission;
    switch (action) {
      case 'HOLD':
        if (!m || !AIRBORNE.has(d.phase)) return { ok: false, reason: `${d.id} 는 비행 중이 아닙니다` };
        this.startHold(rt, clone(d.position), 600, 'OPERATOR', 'RESUME');
        this.log('warn', `관제: ${d.id} 그 자리 정지`, undefined, d.id);
        return { ok: true };
      case 'RESUME':
        if (m?.hold?.reason !== 'OPERATOR') return { ok: false, reason: `${d.id} 는 관제 정지 중이 아닙니다` };
        this.endHold(rt, 'RESUME');
        this.log('good', `관제: ${d.id} 비행 재개`, undefined, d.id);
        return { ok: true };
      case 'RTH':
        if (!m) return { ok: false, reason: `${d.id} 는 임무가 없습니다` };
        if (m.progress.stage === 'SCHEDULED') this.cancelScheduled(rt, '관제 지시');
        else this.returnHome(rt, '관제 지시');
        this.log('warn', `관제: ${d.id} 즉시 복귀`, undefined, d.id);
        return { ok: true };
      case 'GROUND':
        d.grounded = true;
        // 아직 안 떠난 임무는 취소, 비행 중이면 이번 비행은 마치고 돌아와서 쉰다
        if (m?.progress.stage === 'SCHEDULED') this.cancelScheduled(rt, '정비 입고');
        this.log('info', `관제: ${d.id} 정비 입고 (새 임무 제외)`, undefined, d.id);
        return { ok: true };
      case 'UNGROUND':
        d.grounded = false;
        this.log('good', `관제: ${d.id} 정비 끝, 운용 복귀`, undefined, d.id);
        return { ok: true };
    }
  }

  private orderCommand(orderId: string, action: 'PRIORITY' | 'TO_RIDER'): DispatchResult {
    const o = this.ordersById.get(orderId);
    if (!o) return { ok: false, reason: `없는 주문: ${orderId}` };
    if (o.status === 'DELIVERED' || o.status === 'FAILED' || o.mode === 'RIDER') return { ok: false, reason: `${o.id} 는 이미 끝났거나 라이더 주문입니다` };
    if (action === 'PRIORITY') {
      o.priority = true;
      const k = this.kitchenByStore.get(o.storeId)!;
      const qi = k.queue.indexOf(o.id);
      if (qi > 0) {
        k.queue.splice(qi, 1);
        k.queue.unshift(o.id);
      }
      const di = this.queue.indexOf(o.id);
      if (di > 0) {
        this.queue.splice(di, 1);
        this.queue.unshift(o.id);
      }
      this.log('info', `관제: 주문 ${o.id} 우선 배송`);
      return { ok: true };
    }
    // 라이더로: 이미 드론에 실렸으면 안 된다
    if (o.status === 'LOADING' || o.t.takeoff !== undefined) return { ok: false, reason: `${o.id} 는 이미 드론에 실렸습니다` };
    if (o.droneId) {
      const rt = this.byId.get(o.droneId);
      if (rt?.mission?.orderId === o.id && rt.mission.progress.stage === 'SCHEDULED') this.cancelScheduled(rt, '라이더로 전환');
    }
    o.forceRider = true;
    const k = this.kitchenByStore.get(o.storeId)!;
    const ri = k.ready.indexOf(o.id);
    if (ri >= 0) k.ready.splice(ri, 1);
    const qi = this.queue.indexOf(o.id);
    if (qi >= 0) this.queue.splice(qi, 1);
    // 음식이 준비됐으면 바로, 아직이면 포장이 끝날 때 넘긴다
    if (ri >= 0 || qi >= 0) this.toRider(o, '관제 지시');
    else this.log('info', `관제: 주문 ${o.id} 포장이 끝나면 라이더로`);
    return { ok: true };
  }

  // ── 사고 분석 ──

  /** 지금 시각의 예측 위치 (예약할 때 계산한 궤적) */
  private predictedNow(m: Mission): Vec3 | null {
    if (!m.track.length) return null;
    const start = m.trackStartStep ?? m.legs.departStep;
    const f = Math.max(0, (this.stepCount - start) / this.stepsPerSlot);
    const i = Math.min(m.track.length - 1, Math.floor(f));
    const j = Math.min(m.track.length - 1, i + 1);
    const t = f - Math.floor(f);
    const a = m.track[i];
    const b = m.track[j];
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
  }

  private droneContext(rt: DroneRuntime): DroneContext {
    const d = rt.drone;
    const m = rt.mission;
    const leg = m ? this.currentLeg(m) : undefined;
    const pr = m?.progress;
    const predicted = m ? this.predictedNow(m) : null;
    const bal = m ? this.balconyTargets.has(m.stationId) : false;
    const legs = pr?.stage === 'OUTBOUND' ? m!.legs.out : pr?.stage === 'RETURN' ? m!.legs.back : null;
    const lastLeg = !!legs && !!pr && pr.legIndex === legs.length - 1;
    const end = leg?.waypoints[leg.waypoints.length - 1];
    return {
      id: d.id,
      phase: d.phase,
      role: d.role,
      leg: leg?.kind ?? null,
      stage: pr?.stage ?? null,
      orderId: d.orderId,
      dropoff: d.dropoffLabel,
      position: clone(d.position),
      speedMs: Math.hypot(d.velocity.x, d.velocity.y, d.velocity.z),
      windMs: d.weather?.windMs ?? Math.hypot(rt.lastWind.x, rt.lastWind.y),
      crossTrackM: m && !m.hold && !m.padWait ? this.crossTrack(d) : 0,
      deviationM: predicted ? Math.hypot(d.position.x - predicted.x, d.position.y - predicted.y, d.position.z - predicted.z) : null,
      predicted,
      holdReason: m?.hold ? holdLabel[m.hold.reason] : null,
      alert: d.alert,
      battery: d.battery,
      replan: m?.replan?.reason ?? null,
      replanAgoSec: m?.replan ? (this.stepCount - m.replan.step) * this.dt : null,
      slipSec: m ? Math.max(0, (m.legs.departStep - m.plannedDepartStep) * this.dt) : 0,
      balconyLeg: bal && !!pr && ((pr.stage === 'OUTBOUND' && lastLeg) || (pr.stage === 'RETURN' && pr.legIndex === 0) || pr.stage === 'DWELL'),
      toLandingM: leg?.kind === 'DESCEND' && lastLeg && end ? Math.hypot(d.position.x - end.x, d.position.y - end.y) : null,
    };
  }

  /** 관련 드론의 직전 30초 기록 */
  private recentLog(ids: string[]): string[] {
    return this.hazardLog
      .filter((l) => l.t >= this.time - 30 && ((l.droneId && ids.includes(l.droneId)) || ids.some((id) => l.text.includes(id))))
      .slice(-8)
      .map((l) => `T+${l.t.toFixed(1)}s ${l.text}`);
  }

  private pushIncident(i: Omit<Incident, 'id' | 't' | 'recent'>): Incident {
    const inc: Incident = { ...i, id: `I${String(++this.incidentSeq).padStart(3, '0')}`, t: this.time, recent: this.recentLog(i.droneIds) };
    this.incidents.push(inc);
    if (this.incidents.length > INCIDENT_LIMIT) this.incidents.splice(0, this.incidents.length - INCIDENT_LIMIT);
    return inc;
  }

  /** 두 점을 잇는 선이 건물 안전 여유 밖으로만 지나가는지 (2m 간격 표본) */
  private segmentClear(a: Vec3, b: Vec3): boolean {
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 2));
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      if (!this.clearOfBuildings({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t })) return false;
    }
    return true;
  }

  /** 건물 옆면 안전 여유(경로 탐색과 같은 값) 밖인지 */
  /**
   * 바람 속 지상 대기: 출발 드론이 도크 패드를 잡기 직전에 본다.
   * 내 도크 패드에 내리려고 기다리는 드론이 있으면(착륙 우선) 또는 목적지 패드에 이미 대기 드론이 있으면 땅에서 기다린다.
   * 한 임무에서 groundHoldMaxSec 를 넘으면 그냥 출발한다 (무한 대기 방지).
   */
  private groundHold(rt: DroneRuntime): boolean {
    const max = this.config.traffic.groundHoldMaxSec;
    const m = rt.mission!;
    if (max <= 0 || !this.windy() || (m.groundHeldSec ?? 0) >= max) return false;
    const last = m.legs.out[m.legs.out.length - 1];
    const dest = last ? last.waypoints[last.waypoints.length - 1] : null;
    const home = this.padKey(m.dockPad);
    const destKey = dest ? this.padKey(dest) : null;
    const waiting = this.runtimes.some((o) => o !== rt && o.mission?.padWait && (o.mission.padWaitKey === home || o.mission.padWaitKey === destKey));
    if (!waiting) return false;
    m.groundHeldSec = (m.groundHeldSec ?? 0) + 2 * this.stepsPerSlot * this.dt;
    if (!m.groundHeld) {
      m.groundHeld = true;
      this.groundHolds++;
    }
    return true;
  }

  /**
   * 패드를 못 잡았을 때 기다릴 자리. 패드는 한 줄(동서)로 놓여 있으므로 남북 쪽(들어온 쪽 먼저)을 우선하고,
   * 같은 패드를 이미 기다리는 드론과는 이격 거리 이상 떨어진 칸을 고른다 (모두 한 점에 모여 서로 양보하지 않게).
   * 칸은 패드 둘레 PAD_WAIT_OFFSET_M 원 위 45° 간격, 다 차면 한 바퀴 바깥 원.
   */
  private padWaitSpot(rt: DroneRuntime, pad: Vec3): Vec3 {
    const d = rt.drone;
    const key = this.padKey(pad);
    const others = this.runtimes.filter((o) => o !== rt && o.mission?.padWait && o.mission.padWaitKey === key).map((o) => o.mission!.padWait!);
    const prev = (rt.mission && this.previousWaypoint(rt.mission)) ?? d.position;
    const side = prev.y >= pad.y ? 1 : -1;
    const sep = this.config.traffic.minSeparationM + this.config.traffic.tacticalExtraM;
    // 들어온 쪽 정남·정북부터, 좌우로 번갈아 45°씩
    const order = [0, 45, -45, 180, 135, -135, 90, -90];
    for (const ring of [PAD_WAIT_OFFSET_M, PAD_WAIT_OFFSET_M + sep + 2]) {
      for (const deg of order) {
        const a = ((side > 0 ? 0 : 180) + deg) * (Math.PI / 180);
        const p = { x: pad.x + Math.sin(a) * ring, y: pad.y + Math.cos(a) * ring, z: d.position.z };
        if (others.some((q) => Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) < sep)) continue;
        if (!this.clearOfBuildings(p)) continue;
        return p;
      }
    }
    return { x: pad.x, y: pad.y + side * PAD_WAIT_OFFSET_M, z: d.position.z };
  }

  private clearOfBuildings(p: Vec3): boolean {
    const pf = this.config.pathfinding;
    return this.map.buildings.every((b) => b.heightM + pf.verticalClearanceM <= p.z || distanceToPolygon(p.x, p.y, b.footprint) >= pf.buildingClearanceM);
  }

  /**
   * 대기로 경로에서 벗어났으면, 다음 지점으로 곧장 가지 않고 지금 구간의 가장 가까운 점으로 먼저 돌아간다.
   * (곧장 가면 대각선이 건물 안전 여유를 가로지를 수 있다)
   */
  private rejoinPath(rt: DroneRuntime) {
    const m = rt.mission;
    const d = rt.drone;
    if (!m) return;
    const pr = m.progress;
    if (pr.stage !== 'OUTBOUND' && pr.stage !== 'RETURN') return;
    const legs = pr.stage === 'OUTBOUND' ? m.legs.out : m.legs.back;
    const leg = legs[pr.legIndex];
    if (!leg) return;
    const i = Math.min(pr.wpIndex, leg.waypoints.length - 1);
    const a = leg.waypoints[Math.max(0, i - 1)];
    const b = leg.waypoints[i];
    const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
    const l2 = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((d.position.x - a.x) * ab.x + (d.position.y - a.y) * ab.y + (d.position.z - a.z) * ab.z) / l2)) : 0;
    const q = { x: a.x + ab.x * t, y: a.y + ab.y * t, z: a.z + ab.z * t };
    if (Math.hypot(d.position.x - q.x, d.position.y - q.y, d.position.z - q.z) < REJOIN_M) return;
    // 지금 자리에서 다음 지점으로 곧장 가도 건물 여유 밖이면 그대로 간다 (돌아가면 느려지고 양보가 늘어난다)
    if (this.segmentClear(d.position, b)) return;
    // 후보 구간은 캐시와 공유하므로 이 구간만 복사해서 고친다
    const wps = [...leg.waypoints];
    wps.splice(i, 0, q);
    legs[pr.legIndex] = { ...leg, waypoints: wps };
    pr.wpIndex = i;
  }

  /** 지금 수직 이착륙 구간이면 그 기둥과 건물의 관계 (옥상 위 패드인지, 벽까지 거리) */
  private columnInfo(rt: DroneRuntime, b: { footprint: [number, number][] }): { onThisRoof: boolean; wallM: number } | null {
    const m = rt.mission;
    const leg = m ? this.currentLeg(m) : undefined;
    if (!leg) return null;
    const a = leg.waypoints[0];
    const e = leg.waypoints[leg.waypoints.length - 1];
    if (Math.hypot(a.x - e.x, a.y - e.y) > 1 || Math.abs(a.z - e.z) < 2) return null;
    return { onThisRoof: pointInPolygon(e.x, e.y, b.footprint), wallM: distanceToPolygon(e.x, e.y, b.footprint) };
  }

  /** 계획 경로(지금 따라가는 구간)가 그 건물을 지나는지 */
  private pathHitsBuilding(rt: DroneRuntime, buildingId: string): boolean {
    const m = rt.mission;
    const b = this.map.buildings.find((x) => x.id === buildingId);
    if (!m || !b) return false;
    const leg = this.currentLeg(m);
    if (!leg) return false;
    const i = Math.min(m.progress.wpIndex, leg.waypoints.length - 1);
    const a = leg.waypoints[Math.max(0, i - 1)];
    const c = leg.waypoints[i];
    const n = Math.max(2, Math.ceil(Math.hypot(c.x - a.x, c.y - a.y, c.z - a.z)));
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const z = a.z + (c.z - a.z) * t;
      if (z < b.heightM && pointInPolygon(a.x + (c.x - a.x) * t, a.y + (c.y - a.y) * t, b.footprint)) return true;
    }
    return false;
  }

  private recordCrash(rt: DroneRuntime, why: string, hazardId: string | undefined, detail: CrashDetail | undefined) {
    if (!detail || ('skipIncident' in detail && detail.skipIncident)) return;
    const d = rt.drone;
    const c = this.droneContext(rt);
    const title = `${d.id} 추락 — ${why}`;
    if (detail.kind === 'MIDAIR') {
      const o = this.droneContext(detail.other);
      const r = classifySeparation(c, o, detail.distM, this.config.traffic.minSeparationM, this.useReservations);
      this.pushIncident({ kind: 'CRASH', title: `${d.id}·${o.id} 공중 충돌`, droneIds: [d.id, o.id], position: c.position, distM: detail.distM, ...r, drones: [c, o] });
      return;
    }
    if (detail.kind === 'BUILDING') {
      const b = this.map.buildings.find((x) => x.id === detail.buildingId);
      const r = classifyBuildingCrash(c, b?.name ?? detail.buildingId, this.pathHitsBuilding(rt, detail.buildingId), b ? this.columnInfo(rt, b) : null);
      this.pushIncident({ kind: 'CRASH', title, droneIds: [d.id], position: c.position, ...r, drones: [c] });
      return;
    }
    const h = hazardId ? this.hazards.find((x) => x.id === hazardId) : undefined;
    if (detail.kind === 'OBSTACLE') {
      const v = c.speedMs;
      const r = classifyHazardCrash(c, 'OBSTACLE', { discoveredAtM: hazardId ? (this.discoveredAt.get(hazardId) ?? null) : null, brakingM: (v * v) / (2 * this.limits.brakeAccel), sensorM: this.sensorRange() });
      this.pushIncident({ kind: 'CRASH', title, droneIds: [d.id], position: c.position, hazardId, ...r, drones: [c] });
      return;
    }
    if (detail.kind === 'INTRUDER' && h?.spec.kind === 'INTRUDER') {
      const iv = intruderVelocity(h.spec);
      const dv = Math.hypot(d.velocity.x, d.velocity.y) * Math.hypot(iv.x, iv.y);
      const headOn = dv > 0 && (d.velocity.x * iv.x + d.velocity.y * iv.y) / dv < -0.7;
      const r = classifyHazardCrash(c, 'INTRUDER', { adsb: h.spec.adsb, policy: this.policies.INTRUDER, headOn, sensorM: this.sensorRange() });
      this.pushIncident({ kind: 'CRASH', title, droneIds: [d.id], position: c.position, hazardId, ...r, drones: [c] });
      return;
    }
    const r = classifyHazardCrash(c, detail.kind === 'BATTERY' ? 'BATTERY' : 'NO_SITE', {});
    const m = rt.mission;
    if (detail.kind === 'BATTERY' && m) {
      const flown = (this.stepCount - m.legs.departStep) * this.dt;
      r.factors.push(`이륙 후 ${flown.toFixed(0)}초 비행 (예약 때 예측 ${(m.predictedAirSteps * this.dt).toFixed(0)}초), 그중 대기 ${(m.holdSteps * this.dt).toFixed(0)}초`);
      r.factors.push(`바람 배터리 소모 ×${(d.weather?.drainMult ?? 1).toFixed(2)}`);
      if (m.holdSteps * this.dt > 60) r.explanation += ` 대기(양보·돌발)가 ${(m.holdSteps * this.dt).toFixed(0)}초 길어져, 출발 때 계산한 배터리 여유를 넘었습니다.`;
    }
    this.pushIncident({ kind: 'CRASH', title, droneIds: [d.id], position: c.position, hazardId, ...r, drones: [c] });
  }

  private recordSeparation(ra: DroneRuntime, rb: DroneRuntime, distM: number): Incident {
    const a = this.droneContext(ra);
    const b = this.droneContext(rb);
    const r = classifySeparation(a, b, distM, this.config.traffic.minSeparationM, this.useReservations);
    return this.pushIncident({
      kind: 'SEPARATION',
      title: `${a.id}·${b.id} 이격 위반 (${distM.toFixed(1)}m)`,
      droneIds: [a.id, b.id],
      position: { x: (a.position.x + b.position.x) / 2, y: (a.position.y + b.position.y) / 2, z: (a.position.z + b.position.z) / 2 },
      distM,
      ...r,
      drones: [a, b],
    });
  }

  private recordNearMiss(rt: DroneRuntime, h: HazardState, dist: number) {
    if (h.spec.kind !== 'INTRUDER') return;
    const c = this.droneContext(rt);
    const iv = intruderVelocity(h.spec);
    const d = rt.drone;
    const dv = Math.hypot(d.velocity.x, d.velocity.y) * Math.hypot(iv.x, iv.y);
    const headOn = dv > 0 && (d.velocity.x * iv.x + d.velocity.y * iv.y) / dv < -0.7;
    const r = classifyHazardCrash(c, 'INTRUDER', { adsb: h.spec.adsb, policy: this.policies.INTRUDER, headOn, sensorM: this.sensorRange() });
    this.pushIncident({ kind: 'NEAR_MISS', title: `${d.id} 비협조 비행체와 근접 ${dist.toFixed(0)}m`, droneIds: [d.id], position: c.position, distM: dist, hazardId: h.id, ...r, drones: [c] });
  }

  // ── 발코니 도크 ──

  /** 이륙한 패드를 PAD_CLEAR_M 올라갈 때까지 잡고 있는 시간 (스텝, 가속 여유 1초) */
  private get liftSteps(): number {
    return Math.round((PAD_CLEAR_M / this.config.drone.climbRateMs + 1) / this.dt);
  }

  /**
   * 착륙 지점을 떠난 뒤 그 지점을 계속 점유하는 시간 (스텝).
   * 발코니는 벽에서 물러나 복귀 고도까지 올라갈 때까지 같은 벽면에 다른 드론이 내려오면 안 된다. 스테이션은 0.
   */
  private clearSteps(targetId: string, backAlt: number): number {
    const b = this.balconyTargets.get(targetId);
    if (!b) return 0;
    const c = this.config.lastMile.balcony;
    const retreat = Math.hypot(b.point.x - b.approach.x, b.point.y - b.approach.y) / c.retreatSpeedMs;
    const climb = Math.max(0, backAlt - b.approach.z) / this.config.drone.climbRateMs;
    // 가감속 여유 5초
    return Math.round((retreat + climb + 5) / this.dt);
  }

  /** 이 높이 이상인 가장 낮은 경로 탐색 고도층 */
  private layerAbove(z: number): number {
    const pf = this.config.pathfinding;
    return pf.minAltitudeM + Math.max(0, Math.ceil((z - pf.minAltitudeM) / pf.layerHeightM)) * pf.layerHeightM;
  }

  /** 진입점 바람(빌딩풍 포함 평균 × 돌풍 세기)이 기준을 넘는지 */
  private balconyTooWindy(b: BalconyDock): boolean {
    const sample = this.meanWindSampler();
    if (!sample) return false;
    const w = sample(b.approach);
    return Math.hypot(w.x, w.y) * (1 + this.weather!.gustiness) > this.config.lastMile.balcony.maxWindMs;
  }

  // ── 드론 스루: 공유 드론 지원·복귀 ──

  /** 패드 점유 키. 도크 패드는 출발·복귀 키(`도크#d번호`)와 같아야 도크 이동 착륙과 겹치지 않는다 */
  private targetPadKey(id: string, padIndex: number): string {
    const bal = this.balconyTargets.get(id);
    if (bal) return bal.facadeKey;
    return this.docks.has(id) ? `${id}#d${padIndex}` : `${id}#${padIndex}`;
  }

  /** 대략적인 직선 비행 시간 (s): 순항 + 상승·하강 */
  private etaSec(from: Vec3, to: Vec3): number {
    const v = this.config.drone.cruiseSpeedKmh / 3.6;
    const alt = this.config.altitude.cruiseM;
    const climb = Math.max(0, alt - from.z) / this.config.drone.climbRateMs;
    const descend = Math.max(0, alt - to.z) / this.config.drone.descentRateMs;
    return Math.hypot(to.x - from.x, to.y - from.y) / v + climb + descend;
  }

  /** 도크 격납고를 쓰는(또는 오고 있는) 드론 수 */
  private dockLoad(dockId: string): number {
    return this.runtimes.filter((r) => r.drone.phase !== 'FAILED' && (r.drone.homeDockId === dockId || r.drone.ferryTo === dockId)).length;
  }

  /**
   * 가게 패드에서 드론을 기다리는 주문이 가게 쪽 드론(대기 중 + 곧 돌아올 드론 + 오고 있는 지원 드론)보다 많으면
   * 가장 가까운 공유 드론을 보낸다. 지원 나간 드론이 한동안 할 일이 없으면 소속 도크로 돌려보낸다.
   */
  private rebalance() {
    const waitingByStore = new Map<string, number>();
    for (const id of this.queue) {
      const o = this.ordersById.get(id)!;
      waitingByStore.set(o.storeId, (waitingByStore.get(o.storeId) ?? 0) + 1);
    }
    const free = (r: DroneRuntime) => !r.mission && r.drone.phase === 'IDLE' && r.drone.swapUntil === null && !r.drone.grounded;
    for (const k of this.kitchens) {
      const target = this.docks.get(k.dockId);
      if (target?.kind !== 'THRU') continue;
      const waiting = waitingByStore.get(k.storeId) ?? 0;
      if (!waiting) continue;
      // 공유 드론이 오는 데 걸리는 시간보다 빨리 돌아오는 가게 드론이 있으면 그 드론을 기다린다
      const nearest = this.runtimes
        .filter((r) => r.drone.role === 'SHARED' && free(r) && r.drone.homeDockId !== target.id)
        .reduce((best, r) => Math.min(best, this.etaSec(r.drone.position, target.position)), Infinity);
      const soon = Number.isFinite(nearest) ? nearest : 0;
      const supply = this.runtimes.filter((r) => {
        const d = r.drone;
        if (d.ferryTo === target.id) return true;
        if (d.homeDockId !== target.id || d.ferryTo) return false;
        if (!r.mission) return d.phase === 'IDLE' && !d.grounded && (d.swapUntil === null || d.swapUntil - this.time < soon);
        return d.phase === 'RETURN' && this.etaSec(d.position, target.position) < soon;
      }).length;
      let need = waiting - supply;
      if (need <= 0) continue;
      const slots = dockParking(this.map, target).length;
      // 다른 가게에 지원 나가 있어도 그 가게에 기다리는 주문이 없으면 바로 옮겨 간다
      const donors = this.runtimes
        .filter((r) => r.drone.role === 'SHARED' && free(r) && r.drone.homeDockId !== target.id)
        .filter((r) => {
          const at = this.docks.get(r.drone.homeDockId)!;
          return at.kind !== 'THRU' || !(waitingByStore.get(at.storeId!) ?? 0);
        })
        .sort((a, b) => dist2(a.drone.position, target.position) - dist2(b.drone.position, target.position));
      for (const rt of donors) {
        if (need <= 0 || this.dockLoad(target.id) >= slots) break;
        const from = rt.drone.homeDockId;
        if (this.docks.get(from)!.buildingId === target.buildingId) {
          // 같은 옥상: 날지 않고 바닥으로 옮긴다
          this.fleetStats.loansStarted++;
          this.settleAt(rt, target.id, GROUND_MOVE_SEC);
          need--;
          this.log('info', `공유 드론 ${rt.drone.id}: 같은 옥상 ${this.docks.get(from)?.name ?? from} → ${target.name ?? target.id} 지원 (지상 이동, 기다리는 주문 ${waiting}건)`, undefined, rt.drone.id);
          continue;
        }
        const res = this.schedule(rt, target.id, null, 0, true);
        if (res.ok) {
          need--;
          this.fleetStats.loansStarted++;
          this.log('info', `공유 드론 ${rt.drone.id}: ${this.docks.get(from)?.name ?? from} → ${target.name ?? target.id} 지원 (기다리는 주문 ${waiting}건)`, undefined, rt.drone.id);
          continue;
        }
        if (res.reason === 'battery') {
          rt.drone.swapUntil = this.time + this.config.drone.batterySwapSec;
          continue;
        }
        break;
      }
    }
    // 지원 끝: 할 일 없이 기다린 공유 드론은 소속 도크로
    const idleSteps = Math.round(this.config.fleet.loanReturnIdleSec / this.dt);
    for (const rt of this.runtimes) {
      const d = rt.drone;
      if (d.role !== 'SHARED' || d.homeDockId === d.baseDockId || !free(rt)) continue;
      if (this.stepCount - rt.idleSinceStep < idleSteps) continue;
      if (waitingByStore.get(d.storeId ?? '') ?? 0) continue;
      if (this.dockLoad(d.baseDockId) >= dockParking(this.map, this.docks.get(d.baseDockId)!).length) continue;
      if (this.docks.get(d.homeDockId)!.buildingId === this.docks.get(d.baseDockId)!.buildingId) {
        this.settleAt(rt, d.baseDockId, GROUND_MOVE_SEC);
        this.log('info', `공유 드론 ${d.id}: 지원 끝, ${this.docks.get(d.baseDockId)?.name ?? d.baseDockId}로 복귀 (지상 이동)`, undefined, d.id);
        continue;
      }
      const res = this.schedule(rt, d.baseDockId, null, 0, true);
      if (res.ok) this.log('info', `공유 드론 ${d.id}: 지원 끝, ${this.docks.get(d.baseDockId)?.name ?? d.baseDockId}로 복귀`, undefined, d.id);
      else if (res.reason === 'battery') d.swapUntil = this.time + this.config.drone.batterySwapSec;
    }
  }

  /** 도크 이동 착륙: 임무를 끝내고 목적 도크 격납고로 들어가 그 도크 소속이 된다 */
  private finishFerry(rt: DroneRuntime) {
    const d = rt.drone;
    const to = rt.mission!.ferryTo!;
    this.table.release(d.id, 0);
    this.releaseBusy(d.id);
    this.unlockAll(d.id);
    rt.mission = null;
    d.path = [];
    d.route = null;
    d.orderId = null;
    d.cruiseAltM = null;
    d.payloadKg = 0;
    d.departAt = null;
    d.velocity = { x: 0, y: 0, z: 0 };
    this.settleAt(rt, to, TAXI_SEC);
  }

  /** 도크 격납고 빈 칸으로 들어가 그 도크 소속이 된다 (도크 이동 착륙 또는 같은 옥상 지상 이동) */
  private settleAt(rt: DroneRuntime, to: string, taxiSec: number) {
    const d = rt.drone;
    d.ferryTo = null;
    const dock = this.docks.get(to)!;
    d.homeDockId = to;
    d.storeId = dock.kind === 'THRU' ? (dock.storeId ?? null) : null;
    const taken = new Set(this.runtimes.filter((r) => r !== rt && r.drone.homeDockId === to).map((r) => this.padKey(r.slot)));
    const slots = dockParking(this.map, dock);
    rt.slot = slots.find((p) => !taken.has(this.padKey(p))) ?? slots[0];
    d.taxi = { from: clone(d.position), to: clone(rt.slot), start: this.time, end: this.time + taxiSec };
    d.position = clone(rt.slot);
    if (d.alert && !d.linkLostUntil) d.alert = null;
    rt.idleSinceStep = this.stepCount;
    this.setPhase(rt, 'IDLE');
    if (to === d.baseDockId) this.fleetStats.returnsDone++;
    else this.fleetStats.loansDone++;
    if (d.battery < this.config.drone.swapBelowBattery) d.swapUntil = this.time + this.config.drone.batterySwapSec;
  }

  // ── 패드 잠금 ──

  private padKey(p: Vec3): string {
    return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  }

  private tryLockPad(p: Vec3, droneId: string): boolean {
    const k = this.padKey(p);
    const owner = this.padLock.get(k);
    if (owner && owner !== droneId) return false;
    this.padLock.set(k, droneId);
    return true;
  }

  private unlockPad(p: Vec3, droneId: string) {
    const k = this.padKey(p);
    if (this.padLock.get(k) === droneId) this.padLock.delete(k);
  }

  private unlockAll(droneId: string) {
    for (const [k, v] of this.padLock) if (v === droneId) this.padLock.delete(k);
  }

  /** 지금 구간의 바로 앞 웨이포인트 (하강 구간이면 직전 순항 구간의 끝 앞) */
  private previousWaypoint(m: Mission): Vec3 | undefined {
    const pr = m.progress;
    const legs = pr.stage === 'OUTBOUND' ? m.legs.out : m.legs.back;
    const prevLeg = legs[pr.legIndex - 1];
    return prevLeg?.waypoints[prevLeg.waypoints.length - 2];
  }

  private currentLeg(m: Mission): Leg | undefined {
    const pr = m.progress;
    if (pr.stage === 'OUTBOUND') return m.legs.out[pr.legIndex];
    if (pr.stage === 'RETURN') return m.legs.back[pr.legIndex];
    return undefined;
  }

  private startLoading(rt: DroneRuntime, toPad: boolean) {
    const m = rt.mission!;
    const d = rt.drone;
    m.loading = true;
    if (toPad) {
      m.onPad = true;
      d.taxi = { from: clone(d.position), to: clone(m.dockPad), start: this.time, end: this.time + Math.min(TAXI_SEC, this.config.kitchen.loadSec * 0.4) };
      d.position = clone(m.dockPad);
    }
    d.payloadKg = m.payloadKg;
    const o = m.orderId ? this.ordersById.get(m.orderId) : undefined;
    if (o) {
      o.status = 'LOADING';
      o.t.loadStart = this.time;
    }
  }

  private nearestOpenStation(fromId: string): Station | null {
    const from = this.stations.get(fromId)!.position;
    return (
      this.map.stations
        .filter((s) => s.id !== fromId && !this.closedStations.has(s.id))
        .sort((a, b) => dist2(a.position, from) - dist2(b.position, from))[0] ?? null
    );
  }

  private flyMission(cmd: Extract<SimCommand, { type: 'FLY_MISSION' }>): DispatchResult {
    const dock = this.docks.get(cmd.fromDockId);
    if (!dock) return { ok: false, reason: `없는 도크: ${cmd.fromDockId}` };
    if (!this.stations.has(cmd.toStationId)) return { ok: false, reason: `없는 스테이션: ${cmd.toStationId}` };
    if (this.closedStations.has(cmd.toStationId)) return { ok: false, reason: `${this.stationName(cmd.toStationId)} 는 폐쇄 중입니다` };
    const payload = cmd.payloadKg ?? this.config.fleet.missionPayloadKg;
    if (payload > this.config.drone.maxPayloadKg) {
      return { ok: false, reason: `탑재 중량 ${payload}kg 이 최대 ${this.config.drone.maxPayloadKg}kg 을 넘습니다` };
    }
    const rt = cmd.droneId
      ? this.byId.get(cmd.droneId)
      : this.runtimes
          .filter((r) => !r.mission && r.drone.phase === 'IDLE' && r.drone.swapUntil === null && r.drone.homeDockId === dock.id)
          .sort((a, b) => b.drone.battery - a.drone.battery)[0];
    if (!rt) return { ok: false, reason: `${dock.name ?? dock.id} 에 대기 중인 드론이 없습니다` };
    if (rt.mission) return { ok: false, reason: `${rt.drone.id} 는 이미 임무 중입니다` };
    if (rt.drone.phase === 'FAILED') return { ok: false, reason: `${rt.drone.id} 는 운용 불가 상태입니다` };
    if (rt.drone.homeDockId !== dock.id) return { ok: false, reason: `${rt.drone.id} 는 ${dock.id} 소속이 아닙니다` };
    const res = this.schedule(rt, cmd.toStationId, null, payload);
    return res.ok ? { ok: true, droneId: rt.drone.id } : { ok: false, reason: res.detail };
  }

  /** 예약 테이블·패드·배터리를 모두 만족하는 가장 이른 출발을 찾아 임무를 확정한다 */
  private schedule(rt: DroneRuntime, stationId: string, orderId: string | null, payloadKg: number, ferry = false): ScheduleResult {
    const station = this.stations.get(stationId)!;
    const pads = this.pads.get(stationId)!;
    const dockId = rt.drone.homeDockId;
    const dPads = this.dockPads.get(dockId)!;
    const t = this.config.traffic;
    const balcony = this.balconyTargets.get(stationId);
    const dwellSteps = Math.round((balcony ? this.config.lastMile.balcony.dropSec : this.config.drone.stationDwellSec) / this.dt);
    // 도크 이동은 실을 화물이 없다: 패드로 옮기는 시간(1칸)만
    const loadSteps = ferry ? this.stepsPerSlot : Math.round(this.config.kitchen.loadSec / this.dt);
    const bay = this.docks.get(dockId)?.kind === 'THRU';
    const baseSlot = Math.floor((this.stepCount + loadSteps) / this.stepsPerSlot) + 1;
    const delaySlots: number[] = [];
    const maxDelay = this.useReservations ? t.maxDepartureDelaySec : 0;
    for (let s = 0; s <= maxDelay + 1e-9; s += t.delayStepSec) delaySlots.push(Math.round(s / t.slotSec));
    const cruise = this.config.altitude.cruiseM;
    let alts: readonly (readonly [number, number])[] = this.useReservations ? t.altitudePairsM : [[cruise, cruise]];
    // 기체 한계를 쓰고 바람이 있으면 낮은 고도도 후보로 (높은 고도가 한계를 넘을 때 쓴다)
    const envelope = this.envelopeLimitMs();
    if (envelope !== null && this.useReservations && this.weather!.windMeanMs > 0.5) alts = [...alts, ...t.windyAltitudePairsM];
    if (balcony) {
      // 고층 발코니: 순항 고도가 진입 높이보다 (수직 여유만큼) 높아야 한다
      const need = this.layerAbove(balcony.approach.z + this.config.pathfinding.verticalClearanceM);
      const lifted = alts.map(([o, b]) => [Math.max(o, need), Math.max(b, need)] as const);
      alts = lifted.filter((a, i) => lifted.findIndex((x) => x[0] === a[0] && x[1] === a[1]) === i);
    }

    // 예측은 (도크 패드, 스테이션 패드, 고도) 로 정해지므로 모든 드론이 공유하고, 출발 지연과 무관하다
    const candidate = (alt: readonly [number, number], dp: number, padIndex: number) => {
      const key = `${dockId}#${dp}|${stationId}#${padIndex}@${alt[0]}/${alt[1]}`;
      if (!this.candidateCache.has(key)) {
        this.candidateCache.set(key, this.buildCandidate(dockId, dp, station, padIndex, alt[0], alt[1], dwellSteps));
      }
      return this.candidateCache.get(key)!;
    };

    // 순항 고도 평균 바람·날씨 기준 소모율
    const cruiseWind = this.weather!.windMeanMs * shearFactor(this.config.altitude.cruiseM, this.config);
    const rate = batteryRateFactor(cruiseWind, this.weather!, this.config) / this.config.drone.enduranceSec;
    let sawRoute = false;
    let batteryShort = false;
    let tooWindy = false;
    const sidePerMs = t.windSideClearancePerMs;
    for (const delay of delaySlots) {
      const departSlot = baseSlot + delay;
      const departStep = departSlot * this.stepsPerSlot;
      for (const alt of alts) {
        for (let dp = 0; dp < dPads.length; dp++) {
          for (let p = 0; p < pads.length; p++) {
            const c = candidate(alt, dp, p);
            if (!c) continue;
            sawRoute = true;
            if (envelope !== null && this.candidateMaxGust(c) > envelope) {
              tooWindy = true;
              continue;
            }
            if (sidePerMs !== null && this.weather!.windMeanMs > 0.5 && this.candidateSideClear(c) < sidePerMs * this.candidateMaxGust(c)) {
              tooWindy = true;
              continue;
            }
            const need = c.pred.airborneSteps * this.dt * rate * this.config.drone.batterySafetyFactor + this.config.drone.batteryReserve + this.config.drone.windReservePerMs * cruiseWind;
            if (rt.drone.battery < need) {
              batteryShort = true;
              continue;
            }
            const from = departStep + c.pred.outDescendStep;
            const to = departStep + c.pred.returnStartStep + this.clearSteps(stationId, alt[1]) + this.liftSteps;
            if (this.padKeyOverlaps(this.targetPadKey(stationId, p), from, to)) continue;
            // 도크 패드: 출발 직전 1칸, 복귀 착륙 직후 1칸 동안 비어 있어야 한다
            const dkey = `${dockId}#d${dp}`;
            const done = departStep + c.pred.doneStep;
            const backDescend = departStep + c.pred.backDescendStep;
            const padFrom = departStep - (bay ? this.stepsPerSlot : Math.max(loadSteps, this.stepsPerSlot));
            if (this.padKeyOverlaps(dkey, padFrom, departStep + this.liftSteps)) continue;
            if (this.padKeyOverlaps(dkey, backDescend, done + this.stepsPerSlot)) continue;
            if (this.useReservations && !this.table.isFree(rt.drone.id, departSlot, c.pred.footprint)) continue;

            this.commit(rt, c, departStep, departSlot, stationId, orderId, payloadKg, from, to, dkey, departStep - loadSteps, ferry);
            this.addBusy(dkey, padFrom, departStep + this.liftSteps, rt.drone.id);
            this.addBusy(dkey, backDescend, done + this.stepsPerSlot, rt.drone.id);
            this.trafficDelaySumSec += delay * t.slotSec;
            if (alt[0] !== cruise) this.altitudeShifted++;
            return { ok: true };
          }
        }
      }
    }
    if (!sawRoute) return { ok: false, reason: 'route', detail: `${station.name ?? station.id} 까지 경로가 없습니다` };
    if (tooWindy && !batteryShort && delaySlots.length > 0 && this.allTooWindy(alts, dPads.length, pads.length, candidate, envelope, sidePerMs))
      return { ok: false, reason: 'weather', detail: `${station.name ?? station.id} 까지 모든 경로가 바람 기준(기체 한계${envelope !== null ? ` 돌풍 ${envelope.toFixed(1)}m/s` : ''}${sidePerMs !== null ? '·옆 건물 여유' : ''})을 넘습니다` };
    if (batteryShort) return { ok: false, reason: 'battery', detail: `${rt.drone.id} 배터리 부족` };
    return { ok: false, reason: 'traffic', detail: '혼잡: 예약 가능한 출발 시각이 없습니다' };
  }

  /** 기체 한계 돌풍 (m/s). 끔이면 null */
  private envelopeLimitMs(): number | null {
    const r = this.config.wind.envelopeGustRatio;
    return r === null ? null : r * kmhToMs(this.config.drone.maxAirspeedKmh);
  }

  /** 경로(편도·복귀) 위 최대 예상 돌풍: 20m 간격으로 평균 바람(고도 시어·빌딩풍)을 재고 돌풍 계수를 곱한다 */
  private candidateMaxGust(c: Candidate): number {
    if (c.maxGust && c.maxGust.sig === this.windSig) return c.maxGust.ms;
    const w = this.weather!;
    let max = 0;
    for (const path of [c.outPath, c.backPath]) {
      for (let i = 0; i + 1 < path.length; i++) {
        const a = path[i];
        const b = path[i + 1];
        const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 20));
        for (let k = 0; k <= n; k++) {
          const p = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n, z: a.z + ((b.z - a.z) * k) / n };
          const v = meanWindAt(p, w, this.zones, this.config);
          max = Math.max(max, Math.hypot(v.x, v.y));
        }
      }
    }
    const ms = max * (1 + this.config.wind.envelopeGustPerGustiness * w.gustiness);
    c.maxGust = { sig: this.windSig, ms };
    return ms;
  }

  private candidateSideClear(c: Candidate): number {
    if (c.sideClearM !== undefined) return c.sideClearM;
    let min = Infinity;
    for (const path of [c.outPath, c.backPath]) {
      for (let i = 0; i + 1 < path.length; i++) {
        const a = path[i];
        const b = path[i + 1];
        // 순항 구간만 (수직 이착륙은 느리고 패드 위라 제외)
        if (Math.abs(b.z - a.z) > 2 || Math.min(a.z, b.z) < this.config.pathfinding.minAltitudeM - 1) continue;
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const n = Math.max(1, Math.ceil(len / 5));
        for (let k = 0; k <= n; k++) {
          const x = a.x + ((b.x - a.x) * k) / n;
          const y = a.y + ((b.y - a.y) * k) / n;
          const z = a.z + ((b.z - a.z) * k) / n;
          for (const bd of this.map.buildings) {
            if (bd.heightM < z - 1) continue;
            min = Math.min(min, distanceToPolygon(x, y, bd.footprint));
          }
        }
      }
    }
    c.sideClearM = min;
    return min;
  }

  /** 출발 시각과 관계없이 모든 후보가 바람 때문에 막혔나 (혼잡과 구분) */
  private allTooWindy(
    alts: readonly (readonly [number, number])[],
    nDock: number,
    nPads: number,
    candidate: (alt: readonly [number, number], dp: number, p: number) => Candidate | null,
    limit: number | null,
    sidePerMs: number | null,
  ): boolean {
    for (const alt of alts) for (let dp = 0; dp < nDock; dp++) for (let p = 0; p < nPads; p++) {
      const c = candidate(alt, dp, p);
      if (!c) continue;
      const g = this.candidateMaxGust(c);
      if ((limit === null || g <= limit) && (sidePerMs === null || this.candidateSideClear(c) >= sidePerMs * g)) return false;
    }
    return true;
  }

  private buildCandidate(
    dockId: string,
    dockPadIndex: number,
    station: Station,
    padIndex: number,
    outAlt: number,
    backAlt: number,
    dwellSteps: number,
  ): Candidate | null {
    const dockCenter = this.docks.get(dockId)!.position;
    const dockPad = this.dockPads.get(dockId)![dockPadIndex];
    const pad = this.pads.get(station.id)![padIndex];
    const bal = this.balconyTargets.get(station.id);
    // 발코니: 같은 벽면 기준점으로 한 번 계획한 경로를 진입점에 맞춰 쓴다
    const anchor = bal ? bal.anchor : station.position;
    const out = this.planAnchored(dockPad, dockCenter, pad, anchor, outAlt);
    const back = this.planAnchored(pad, anchor, dockPad, dockCenter, backAlt);
    if (!out.ok || !back.ok) return null;
    let outLegs: Leg[];
    let backLegs: Leg[];
    if (bal) {
      const A = bal.approach;
      const D = bal.point;
      const top = { x: dockPad.x, y: dockPad.y, z: outAlt };
      const overA = { x: A.x, y: A.y, z: outAlt };
      const upA = { x: A.x, y: A.y, z: backAlt };
      const overPad = { x: dockPad.x, y: dockPad.y, z: backAlt };
      outLegs = [
        { kind: 'TAKEOFF', waypoints: [clone(dockPad), top] },
        { kind: 'CRUISE', waypoints: [clone(top), ...out.path.slice(1, -1).map(clone), overA] },
        { kind: 'DESCEND', waypoints: [clone(overA), clone(A)] },
        // 벽 쪽으로 천천히 다가가 도크 앞에 선다
        { kind: 'DESCEND', waypoints: [clone(A), clone(D)], maxSpeedMs: this.config.lastMile.balcony.approachSpeedMs },
      ];
      backLegs = [
        { kind: 'TAKEOFF', waypoints: [clone(D), clone(A)], maxSpeedMs: this.config.lastMile.balcony.retreatSpeedMs },
        { kind: 'TAKEOFF', waypoints: [clone(A), upA] },
        { kind: 'CRUISE', waypoints: [clone(upA), ...back.path.slice(1, -1).map(clone), overPad] },
        { kind: 'DESCEND', waypoints: [clone(overPad), clone(dockPad)] },
      ];
    } else {
      outLegs = buildTripLegs(dockPad, pad, outAlt, out.path.slice(1, -1));
      backLegs = buildTripLegs(pad, dockPad, backAlt, back.path.slice(1, -1));
    }
    const legs = { out: outLegs, back: backLegs, dwellSteps };
    let pred: MissionPrediction;
    try {
      pred = predictMission(legs, dockPad, this.limits, this.dt, this.stepsPerSlot, this.table, this.meanWindSampler(), this.windBuffer());
    } catch {
      // 바람이 너무 세서 예측 비행이 끝나지 않는다: 이 조합으로는 배정하지 않는다
      return null;
    }
    const o = flattenLegs(outLegs);
    const b = flattenLegs(backLegs);
    return {
      legs,
      pred,
      outPath: o.path,
      outOffsets: o.offsets,
      backPath: b.path,
      backOffsets: b.offsets,
      outRoute: routeInfo(out),
      backRoute: routeInfo(back),
      outAlt,
      backAlt,
      padIndex,
      dockPadIndex,
      dockPad,
    };
  }

  private commit(
    rt: DroneRuntime,
    c: Candidate,
    departStep: number,
    departSlot: number,
    stationId: string,
    orderId: string | null,
    payloadKg: number,
    padFrom: number,
    padTo: number,
    dockPadKey: string,
    loadStartStep: number,
    ferry: boolean,
  ) {
    // 예약 테이블을 꺼도 예약은 기록한다 (다시 켰을 때 새 임무가 기존 비행을 피하도록)
    this.table.reserve(rt.drone.id, departSlot, c.pred.footprint);
    this.addBusy(this.targetPadKey(stationId, c.padIndex), padFrom, padTo, rt.drone.id);

    // 후보는 캐시에서 공유되므로 경로 배열을 바꿀 수 있게 구간 목록은 복사한다
    rt.mission = {
      orderId,
      stationId,
      ferryTo: ferry ? stationId : null,
      padIndex: c.padIndex,
      dockPad: c.dockPad,
      dockPadKey,
      legs: { out: [...c.legs.out], back: [...c.legs.back], dwellSteps: c.legs.dwellSteps, departStep },
      progress: newProgress(),
      outPath: c.outPath,
      outOffsets: c.outOffsets,
      backPath: c.backPath,
      backOffsets: c.backOffsets,
      outRoute: c.outRoute,
      backRoute: c.backRoute,
      outAlt: c.outAlt,
      backAlt: c.backAlt,
      hold: null,
      emergencyPad: null,
      loadStartStep,
      bay: this.docks.get(rt.drone.homeDockId)?.kind === 'THRU',
      onPad: false,
      liftPad: null,
      track: c.pred.track,
      trackStartStep: null,
      plannedDepartStep: departStep,
      replan: null,
      holdSteps: 0,
      predictedAirSteps: c.pred.airborneSteps,
      padWait: null,
      loading: false,
      payloadKg,
    };
    const d = rt.drone;
    d.departAt = departStep * this.dt;
    d.orderId = orderId;
    d.ferryTo = ferry ? stationId : null;
    const bal = this.balconyTargets.get(stationId);
    const hl = orderId ? this.ordersById.get(orderId)?.household?.label : undefined;
    d.dropoffLabel = bal ? (hl ?? `${this.map.buildings.find((b) => b.id === bal.buildingId)?.name ?? bal.buildingId} ${bal.floor}층`) : null;
    // 화물은 적재를 시작할 때 싣는다
    d.payloadKg = 0;
    d.cruiseAltM = c.outAlt;
    d.pathIndex = 0;
    this.missionsScheduled++;
  }

  private addBusy(key: string, from: number, to: number, owner: string) {
    if (!this.padBusy.has(key)) this.padBusy.set(key, []);
    this.padBusy.get(key)!.push({ from, to, owner });
  }

  private releaseBusy(owner: string) {
    for (const [k, list] of this.padBusy) {
      const kept = list.filter((b) => b.owner !== owner);
      if (kept.length) this.padBusy.set(k, kept);
      else this.padBusy.delete(k);
    }
  }

  private padKeyOverlaps(key: string, from: number, to: number): boolean {
    const busy = this.padBusy.get(key);
    // 같은 스텝에 떠나고 들어오는 것도 막기 위해 끝점을 포함해 비교한다
    return !!busy?.some((b) => from <= b.to + 1 && b.from <= to + 1);
  }

  /**
   * 도크 중심 ↔ 스테이션 중심 경로를 한 번 계획해 두고, 양 끝만 슬롯·패드로 바꿔 쓴다.
   * (슬롯·패드마다 A* 를 새로 돌리면 드론 수 × 패드 수 × 고도 수만큼 탐색해야 한다)
   */
  private planAnchored(from: Vec3, fromAnchor: Vec3, to: Vec3, toAnchor: Vec3, z: number): PlanResult {
    const base = this.planCruise(fromAnchor, toAnchor, z);
    if (base.ok) {
      const r = this.planner.reanchor(base, { x: from.x, y: from.y, z }, { x: to.x, y: to.y, z });
      if (r) return r;
    }
    return this.planCruise(from, to, z);
  }

  private planCruise(from: Vec3, to: Vec3, z: number): PlanResult {
    const key = `${from.x},${from.y}>${to.x},${to.y}@${z}`;
    let r = this.routeCache.get(key);
    if (!r) {
      r = this.planner.plan({ x: from.x, y: from.y, z }, { x: to.x, y: to.y, z });
      this.routeCache.set(key, r);
    }
    return r;
  }

  private prune() {
    const slot = Math.floor(this.stepCount / this.stepsPerSlot);
    this.table.prune(slot);
    for (const [k, list] of this.padBusy) {
      const kept = list.filter((b) => b.to >= this.stepCount);
      if (kept.length) this.padBusy.set(k, kept);
      else this.padBusy.delete(k);
    }
  }

  // ── 공통 ──

  private trafficStats(): TrafficStats {
    return {
      reservationsEnabled: this.useReservations,
      activeViolations: this.activePairs.size,
      violationEvents: this.violationEvents,
      reservedCells: this.table?.size ?? 0,
      missionsScheduled: this.missionsScheduled,
      avgTrafficDelaySec: this.missionsScheduled ? this.trafficDelaySumSec / this.missionsScheduled : 0,
      altitudeShiftRatio: this.missionsScheduled ? this.altitudeShifted / this.missionsScheduled : 0,
      queuedOrders: this.queue.length,
      tacticalHolds: this.tacticalHolds,
      groundHolds: this.groundHolds,
    };
  }

  private stationName(id: string): string {
    return this.stations.get(id)?.name ?? id;
  }

  private log(severity: HazardLogSeverity, text: string, hazardId?: string, droneId?: string) {
    this.hazardLog.push({ t: this.time, severity, text, hazardId, droneId });
    if (this.hazardLog.length > HAZARD_LOG_LIMIT) this.hazardLog.splice(0, this.hazardLog.length - HAZARD_LOG_LIMIT);
  }

  private setPhase(rt: DroneRuntime, to: FlightPhase) {
    const from = rt.drone.phase;
    if (from === to) return;
    rt.drone.phase = to;
    const change: PhaseChange = { t: this.time, droneId: rt.drone.id, from, to };
    this.phaseLog.push(change);
    if (this.phaseLog.length > PHASE_LOG_LIMIT) this.phaseLog.splice(0, this.phaseLog.length - PHASE_LOG_LIMIT);
    this.emit({ type: 'PHASE_CHANGED', ...change });
  }

  private emit(e: SimEvent) {
    for (const fn of this.listeners) fn(e);
  }
}

export function hazardName(s: HazardSpec): string {
  switch (s.kind) {
    case 'TFR':
      return '임시 비행금지구역';
    case 'OBSTACLE':
      return '미등록 장애물';
    case 'INTRUDER':
      return '비협조 비행체';
    case 'BATTERY_DROP':
      return '배터리 급감';
    case 'LINK_LOSS':
      return '통신 두절';
    case 'STATION_CLOSED':
      return '스테이션 폐쇄';
  }
}

function routeInfo(p: Extract<PlanResult, { ok: true }>): RouteInfo {
  const a = p.path[0];
  const b = p.path[p.path.length - 1];
  return {
    rawPath: p.rawPath,
    lengthM: p.lengthM,
    straightM: Math.hypot(b.x - a.x, b.y - a.y),
    estCruiseSec: p.estFlightSec,
    expandedNodes: p.expanded,
    computeMs: p.computeMs,
  };
}

function emptyFleetStats(): FleetStats {
  return { loansStarted: 0, loansDone: 0, returnsDone: 0, sharedOrders: 0 };
}

const ZERO: Vec3 = Object.freeze({ x: 0, y: 0, z: 0 }) as Vec3;

/** crash() 가 단계를 바꾸므로 타입 좁히기를 피하려고 함수로 확인한다 */
const isFailed = (d: Drone) => d.phase === 'FAILED';
const dist2 = (a: Vec3, b: Vec3) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const r0 = (v: number | undefined) => (v === undefined ? '-' : v.toFixed(0));
