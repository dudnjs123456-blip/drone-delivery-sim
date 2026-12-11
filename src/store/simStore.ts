/**
 * 시뮬레이션 엔진·실행기를 보관하고, UI 용 요약 상태를 zustand 로 노출한다.
 * 3D 렌더링은 engine.getSnapshot() 을 useFrame 에서 직접 읽고(리렌더 없음),
 * 패널·미니맵은 publish() 가 10Hz 로 복사해 주는 값을 구독한다.
 */
import { create } from 'zustand';
import { defaultConfig } from '@/sim/config';
import { LocalSimEngine } from '@/sim/engine/LocalSimEngine';
import type { FleetStats, PhaseChange, RiderStats, SimEngine, SimEvent, TrafficStats } from '@/sim/engine/SimEngine';
import { SimRunner } from '@/sim/engine/SimRunner';
import { buildTripLegs, flattenLegs } from '@/sim/flight/route';
import { defaultMap } from '@/sim/map/defaultMap';
import { dockLaunchPads, stationPads } from '@/sim/map/pads';
import { type PlanResult, PathPlanner } from '@/sim/pathfinding/planner';
import type { HazardLogEntry, HazardSettings, HazardSpec, HazardState, ResponsePolicies, SafetyStats } from '@/sim/hazards/types';
import { kitchenProfile } from '@/sim/orders/firstMile';
import { SCENARIOS, type ScenarioRun, scenarioResult } from './scenarios';
import { type DashboardStats, type SegmentKey, computeDashboard } from './orderStats';
import type { DroneRole, DroneWeatherEffect, FleetMode, FlightPhase, Order, OrderStatus, RouteInfo, Vec3 } from '@/sim/types';
import type { WeatherSnapshot, WeatherState } from '@/sim/wind/weather';
import type { Incident } from '@/sim/safety/incidents';

export const engine: SimEngine = new LocalSimEngine();
engine.load(defaultMap, defaultConfig, 1);
export const runner = new SimRunner(engine, defaultConfig.time);

/** 출발 전 경로 미리보기용 계획기 (엔진과 별도 인스턴스, 처음 쓸 때 만든다) */
let previewPlanner: PathPlanner | null = null;

export interface RoutePreview {
  dockId: string;
  stationId: string;
  result: PlanResult;
  /** 이륙·순항·하강을 포함한 전체 경로 (성공 시) */
  fullPath: Vec3[];
}

function computePreview(dockId: string, stationId: string): RoutePreview | null {
  const dock = defaultMap.docks.find((d) => d.id === dockId);
  const station = defaultMap.stations.find((s) => s.id === stationId);
  if (!dock || !station) return null;
  previewPlanner ??= new PathPlanner(defaultMap, defaultConfig);
  const z = defaultConfig.altitude.cruiseM;
  // 실제 비행과 같이 첫 번째 도크 패드 → 첫 번째 스테이션 패드
  const from = dockLaunchPads(defaultMap, dock)[0];
  const to = stationPads(station)[0];
  const result = previewPlanner.plan({ ...from, z }, { ...to, z });
  const fullPath = result.ok ? flattenLegs(buildTripLegs(from, to, z, result.path.slice(1, -1))).path : [];
  return { dockId, stationId, result, fullPath };
}

export interface DroneView {
  id: string;
  phase: FlightPhase;
  position: Vec3;
  velocity: Vec3;
  battery: number;
  payloadKg: number;
  homeDockId: string;
  baseDockId: string;
  role: DroneRole;
  storeId: string | null;
  ferryTo: string | null;
  dropoffLabel: string | null;
  grounded: boolean;
  orderId: string | null;
  /** 엔진의 경로 배열 참조 (비행마다 새 배열이 된다) */
  path: readonly Vec3[];
  pathIndex: number;
  route: RouteInfo | null;
  departAt: number | null;
  swapUntil: number | null;
  cruiseAltM: number | null;
  headingRad: number;
  alert: string | null;
  linkLostUntil: number | null;
  taxi: { from: Vec3; to: Vec3; start: number; end: number } | null;
  ghostPath: Vec3[] | null;
  ghostUntil: number | null;
  weather: DroneWeatherEffect | null;
}

export interface Toast {
  key: number;
  t: number;
  text: string;
  severity: 'info' | 'warn' | 'bad' | 'good';
  droneId?: string;
  /** 표시 시작 (실제 시각 ms) */
  shownAt: number;
}

/** 알림을 화면에 두는 실제 시간 (ms) */
const TOAST_MS = 7000;
const MAX_TOASTS = 5;
let toastSeq = 0;

/** 주문 1건의 구간 (완료 주문 평균) */
export { ORDER_SEGMENTS, SEGMENT_GROUPS, type SegmentKey } from './orderStats';

export interface KitchenView {
  storeId: string;
  dockId: string;
  queue: number;
  /** 조리 중 주문별 진행률 0~1 */
  cooking: number[];
  maxCooking: number;
  /** 포장 대기 + 포장 중 */
  packing: number;
  ready: number;
}

export interface RunnerView {
  id: string;
  kind: 'WALK' | 'LIFT';
  storeId: string;
  phase: 'IDLE' | 'TO_DOCK' | 'BACK';
  carrying: number;
  /** 이동 시작·끝 시각 (s) */
  start: number;
  end: number;
}

export interface OrderSummary {
  total: number;
  byStatus: Partial<Record<OrderStatus, number>>;
  /** 완료 주문의 구간별 평균 (s) */
  avgSegments: Partial<Record<SegmentKey, number>>;
  /** 도크별 적재 선반에서 드론을 기다리는 주문 수 */
  shelfByDock: Record<string, number>;
  /** 완료 주문 평균: 주문 → 이륙, 주문 → 완료 (s) */
  avgWaitSec: number | null;
  avgTotalSec: number | null;
  recent: Order[];
}

export interface CourierView {
  id: string;
  stationId: string;
  phase: 'IDLE' | 'TO_DOOR' | 'IN_BUILDING' | 'BACK';
  carrying: number;
  buildingId: string | null;
  floor: number;
}

export interface StationView {
  stationId: string;
  /** 배송원을 기다리는 주문 */
  queue: number;
  busy: number;
  couriers: number;
}

/** 대시보드 추세 그래프용 표본 (10초마다) */
export interface HistorySample {
  t: number;
  airborne: number;
  delivered: number;
  /** 스테이션 대기 + 드론 대기 */
  waiting: number;
}

export const HISTORY_EVERY_SEC = 10;
const HISTORY_MAX = 360;

interface SimUiState {
  paused: boolean;
  speed: number;
  time: number;
  drones: DroneView[];
  phaseLog: readonly PhaseChange[];
  orders: OrderSummary;
  traffic: TrafficStats;
  alerts: readonly SimEvent[];
  peakOrdersPerMin: number | null;
  hazards: readonly HazardState[];
  hazardLog: readonly HazardLogEntry[];
  safety: SafetyStats;
  policies: ResponsePolicies;
  hazardSettings: HazardSettings;
  kitchens: KitchenView[];
  runners: RunnerView[];
  couriers: CourierView[];
  stations: StationView[];
  dashboard: DashboardStats;
  history: HistorySample[];
  firstMileScale: number;
  fleetMode: FleetMode;
  fleet: FleetStats;
  /** 발코니 도크 보급률, 바람으로 스테이션 전환한 주문 수 */
  balcony: { share: number; fallbacks: number; unreachable: number };
  /** 화면에 그릴 발코니 도크 (진행 중이거나 최근 2분 안에 완료) */
  balconies: BalconyView[];
  /** 사고·위반 기록 (원인 분류 포함) */
  incidents: readonly Incident[];
  /** 배달앱 연동, 관제 운항 중지, 운용 드론 수 */
  platform: { on: boolean; peakPerMin: number; startHour: number; ratePerMin: number; received: number };
  opsSuspended: boolean;
  fleetSize: number;
  setPlatformFeed: (p: { on: boolean; peakPerMin?: number; startHour?: number }) => void;
  setFleetSize: (n: number) => void;
  setOpsSuspend: (on: boolean) => void;
  droneCommand: (droneId: string, action: 'HOLD' | 'RESUME' | 'RTH' | 'GROUND' | 'UNGROUND') => void;
  orderCommand: (orderId: string, action: 'PRIORITY' | 'TO_RIDER') => void;
  scenario: ScenarioRun | null;
  toasts: Toast[];
  weather: WeatherSnapshot;
  /** 라이더 인원·대기·배달비 */
  riders: RiderStats;
  message: { text: string; ok: boolean } | null;
  selection: { dockId: string; stationId: string };
  preview: RoutePreview | null;
  select: (sel: Partial<{ dockId: string; stationId: string }>) => void;
  setSpeed: (s: number) => void;
  togglePause: () => void;
  reset: () => void;
  flyMission: () => void;
  createOrder: () => void;
  /** 그 집에서 주문 (가게를 안 주면 아무 가게). 만든 주문 id */
  orderFromHousehold: (householdId: string, storeId?: string) => string | null;
  setPeak: (perMin: number | null) => void;
  setReservations: (enabled: boolean) => void;
  injectHazard: (spec: HazardSpec, atSec?: number) => { ok: boolean; text: string };
  cancelHazard: (id: string) => void;
  setPolicies: (p: Partial<ResponsePolicies>) => void;
  setHazardSettings: (s: Partial<HazardSettings>) => void;
  setFirstMileScale: (scale: number) => void;
  /** 운영 방식 변경 (처음부터 다시 시작) */
  setFleetMode: (mode: FleetMode) => void;
  setBalconyShare: (share: number) => void;
  /** 원클릭 시나리오 시작. 띄운 드론 id 를 돌려준다 */
  runScenario: (presetId: string) => { ok: true; droneId: string } | { ok: false; text: string };
  dismissToast: (key: number) => void;
  setWeather: (w: Partial<WeatherState>, rampSec?: number) => void;
  setWeatherAuto: (on: boolean) => void;
  scheduleWeather: (inSec: number, w: WeatherState, label: string) => void;
  cancelWeather: (id: string) => void;
  publish: () => void;
}

function readDrones(): DroneView[] {
  return engine.getSnapshot().drones.map((d) => ({
    id: d.id,
    phase: d.phase,
    position: { ...d.position },
    velocity: { ...d.velocity },
    battery: d.battery,
    payloadKg: d.payloadKg,
    homeDockId: d.homeDockId,
    baseDockId: d.baseDockId,
    role: d.role,
    storeId: d.storeId,
    ferryTo: d.ferryTo,
    dropoffLabel: d.dropoffLabel,
    grounded: d.grounded,
    orderId: d.orderId,
    path: d.path,
    pathIndex: d.pathIndex,
    route: d.route,
    departAt: d.departAt,
    swapUntil: d.swapUntil,
    cruiseAltM: d.cruiseAltM,
    headingRad: d.headingRad,
    alert: d.alert,
    linkLostUntil: d.linkLostUntil,
    taxi: d.taxi,
    ghostPath: d.ghostPath,
    ghostUntil: d.ghostUntil,
    weather: d.weather ? { ...d.weather } : null,
  }));
}

const RECENT_ORDERS = 8;

/** 새로 생긴 돌발 상황 로그를 알림으로 만들고, 오래된 알림은 지운다 */
function nextToasts(cur: Toast[], prevLog: readonly HazardLogEntry[], log: readonly HazardLogEntry[]): Toast[] {
  const now = Date.now();
  let out = cur.filter((t) => now - t.shownAt < TOAST_MS);
  if (log.length && log.at(-1) !== prevLog.at(-1)) {
    // 이전에 본 마지막 항목 뒤부터가 새 항목 (로그 앞부분이 잘려도 동작하도록 참조로 찾는다)
    const last = prevLog.at(-1);
    const from = last ? log.lastIndexOf(last) + 1 : 0;
    for (const e of log.slice(from)) {
      out.push({ key: ++toastSeq, t: e.t, text: e.text, severity: e.severity, droneId: e.droneId, shownAt: now });
    }
  }
  if (out.length > MAX_TOASTS) out = out.slice(out.length - MAX_TOASTS);
  return out.length === cur.length && out.every((t, i) => t === cur[i]) ? cur : out;
}

/** 시나리오 진행: 이륙 → 순항 4초 뒤 주입 → 귀환(또는 운용 불가) 시 결과 */
function tickScenario(sc: ScenarioRun | null, snap: ReturnType<SimEngine['getSnapshot']>, save: (s: ScenarioRun) => void) {
  if (!sc || sc.stage === 'DONE') return;
  const d = snap.drones.find((x) => x.id === sc.droneId);
  const p = SCENARIOS.find((x) => x.id === sc.presetId);
  if (!d || !p) return;
  const t = snap.time;
  if (sc.stage === 'LAUNCHING' && d.phase === 'CRUISE') {
    save({ ...sc, stage: 'CRUISING', cruiseSince: t });
  } else if (sc.stage === 'CRUISING' && t - (sc.cruiseSince ?? t) >= 4) {
    const r = engine.dispatch({ type: 'INJECT_HAZARD', spec: p.build(d) });
    save({ ...sc, stage: 'INJECTED', injectedAt: t, hazardId: r.ok ? r.hazardId : undefined });
  } else if (sc.stage === 'INJECTED' && t - (sc.injectedAt ?? t) > 1 && (d.phase === 'IDLE' || d.phase === 'FAILED')) {
    const delivered = snap.phaseLog.some((c) => c.droneId === d.id && c.to === 'LANDED' && c.t >= sc.startedAt);
    save({ ...sc, stage: 'DONE', result: scenarioResult(sc.before, snap.safety, delivered, d.phase === 'FAILED', t - sc.startedAt) });
  } else if (t - sc.startedAt > 1200) {
    save({ ...sc, stage: 'DONE', result: { safe: false, delivered: false, durationSec: t - sc.startedAt, lines: [{ text: '시간 초과 (20분)', tone: 'warn' }] } });
  }
}

function readKitchens(): KitchenView[] {
  const snap = engine.getSnapshot();
  const step = Math.round(snap.time / defaultConfig.time.fixedDtSec);
  return snap.kitchens.map((k) => ({
    storeId: k.storeId,
    dockId: k.dockId,
    queue: k.queue.length,
    cooking: k.cooking.map((j) => Math.min(1, (step - j.startStep) / Math.max(1, j.doneStep - j.startStep))),
    maxCooking: kitchenProfile(defaultConfig, k.storeId).maxCooking,
    packing: k.packQueue.length + k.packing.length,
    ready: k.ready.length,
  }));
}

function readCouriers(): CourierView[] {
  return engine.getSnapshot().couriers.map((c) => ({
    id: c.id,
    stationId: c.stationId,
    phase: c.phase,
    carrying: c.orderIds.length,
    buildingId: c.buildingId,
    floor: c.floor,
  }));
}

function readStations(): StationView[] {
  const snap = engine.getSnapshot();
  return defaultMap.stations.map((st) => {
    const cs = snap.couriers.filter((c) => c.stationId === st.id);
    return {
      stationId: st.id,
      queue: snap.stationQueues.find((q) => q.stationId === st.id)?.queue.length ?? 0,
      busy: cs.filter((c) => c.phase !== 'IDLE').length,
      couriers: cs.length,
    };
  });
}

function nextHistory(prev: HistorySample[], time: number, drones: readonly { phase: FlightPhase }[], dash: DashboardStats, stations: StationView[], shelf: number): HistorySample[] {
  // 초기화하면 시각이 되돌아간다
  if (prev.length && time < prev[prev.length - 1].t) prev = [];
  const bucket = Math.floor(time / HISTORY_EVERY_SEC) * HISTORY_EVERY_SEC;
  if (prev.length && prev[prev.length - 1].t >= bucket) return prev;
  const airborne = drones.filter((d) => d.phase !== 'IDLE' && d.phase !== 'LANDED' && d.phase !== 'FAILED').length;
  const waiting = stations.reduce((a, s) => a + s.queue, 0) + shelf;
  const next = [...prev, { t: bucket, airborne, delivered: dash.delivered, waiting }];
  return next.length > HISTORY_MAX ? next.slice(-HISTORY_MAX) : next;
}

export interface BalconyView {
  orderId: string;
  point: Vec3;
  /** 벽 바깥 법선 방향 (도크 받침대 방향) */
  normal: { x: number; y: number };
  floor: number;
  done: boolean;
}

const BALCONY_KEEP_SEC = 120;

function nextBalconies(prev: BalconyView[], orders: readonly Order[], time: number): BalconyView[] {
  const out: BalconyView[] = [];
  for (const o of orders) {
    if (o.dropoff !== 'BALCONY' || !o.balcony || o.status === 'FAILED' || o.mode === 'RIDER') continue;
    if (o.t.delivered !== undefined && time - o.t.delivered > BALCONY_KEEP_SEC) continue;
    const b = o.balcony;
    const l = Math.hypot(b.point.x - b.approach.x, b.point.y - b.approach.y) || 1;
    out.push({ orderId: o.id, point: b.point, normal: { x: (b.approach.x - b.point.x) / l, y: (b.approach.y - b.point.y) / l }, floor: b.floor, done: o.status === 'DELIVERED' });
  }
  // 바뀐 게 없으면 같은 배열 (리렌더 방지)
  return out.length === prev.length && out.every((v, i) => v.orderId === prev[i].orderId && v.done === prev[i].done) ? prev : out;
}

const incidentKey = (l: readonly Incident[]) => `${l.length}|${l.at(-1)?.id}|${l.at(-1)?.distM?.toFixed(1)}|${l.at(-1)?.endT}`;

function summarizeOrders(orders: readonly Order[], dashboard: DashboardStats, dockOf: (storeId: string) => string = (id) => defaultMap.stores.find((st) => st.id === id)?.dockId ?? ''): OrderSummary {
  const byStatus: Partial<Record<OrderStatus, number>> = {};
  const shelfByDock: Record<string, number> = {};
  let waitSum = 0;
  let totalSum = 0;
  let done = 0;
  for (const o of orders) {
    byStatus[o.status] = (byStatus[o.status] ?? 0) + 1;
    if (o.status === 'WAITING_DRONE') {
      const dock = dockOf(o.storeId);
      shelfByDock[dock] = (shelfByDock[dock] ?? 0) + 1;
    }
    if (o.status === 'DELIVERED' && o.t.takeoff !== undefined && o.t.delivered !== undefined) {
      waitSum += o.t.takeoff - o.t.created;
      totalSum += o.t.delivered - o.t.created;
      done++;
    }
  }
  const avgSegments: Partial<Record<SegmentKey, number>> = dashboard.segAvg;
  return {
    total: orders.length,
    byStatus,
    avgSegments,
    shelfByDock,
    avgWaitSec: done ? waitSum / done : null,
    avgTotalSec: done ? totalSum / done : null,
    recent: orders.slice(-RECENT_ORDERS).reverse().map((o) => ({ ...o, t: { ...o.t } })),
  };
}

export const useSimStore = create<SimUiState>((set, get) => ({
  paused: false,
  speed: 1,
  time: 0,
  drones: readDrones(),
  phaseLog: [],
  orders: summarizeOrders([], computeDashboard([], 0)),
  traffic: engine.getSnapshot().traffic,
  alerts: [],
  peakOrdersPerMin: null,
  hazards: [],
  hazardLog: [],
  safety: engine.getSnapshot().safety,
  policies: engine.getSnapshot().policies,
  hazardSettings: engine.getSnapshot().hazardSettings,
  kitchens: readKitchens(),
  runners: [],
  couriers: readCouriers(),
  stations: readStations(),
  dashboard: computeDashboard([], 0),
  history: [],
  firstMileScale: engine.getSnapshot().firstMileScale,
  fleetMode: engine.getSnapshot().fleetMode,
  fleet: { ...engine.getSnapshot().fleet },
  riders: { ...engine.getSnapshot().riders },
  balcony: { ...engine.getSnapshot().balcony },
  balconies: [],
  incidents: [],
  platform: { ...engine.getSnapshot().platform },
  opsSuspended: false,
  fleetSize: engine.getSnapshot().fleetSize,
  setPlatformFeed: (p) => {
    engine.dispatch({ type: 'SET_PLATFORM_FEED', ...p });
    get().publish();
  },
  setFleetSize: (size) => {
    engine.dispatch({ type: 'SET_FLEET_SIZE', size });
    runner.reset();
    set({ message: null, history: [], scenario: null });
    get().publish();
  },
  setOpsSuspend: (on) => {
    engine.dispatch({ type: 'SET_OPS_SUSPEND', on });
    get().publish();
  },
  droneCommand: (droneId, action) => {
    const r = engine.dispatch({ type: 'DRONE_COMMAND', droneId, action });
    set({ message: r.ok ? null : { text: r.reason, ok: false } });
    get().publish();
  },
  orderCommand: (orderId, action) => {
    const r = engine.dispatch({ type: 'ORDER_COMMAND', orderId, action });
    set({ message: r.ok ? null : { text: r.reason, ok: false } });
    get().publish();
  },
  scenario: null,
  toasts: [],
  weather: engine.getSnapshot().weather,
  message: null,
  selection: { dockId: defaultMap.docks[0].id, stationId: defaultMap.stations[0].id },
  preview: null,

  select: (sel) => {
    const selection = { ...get().selection, ...sel };
    set({ selection, preview: computePreview(selection.dockId, selection.stationId), message: null });
  },
  setSpeed: (speed) => {
    runner.speed = speed;
    set({ speed });
  },
  togglePause: () => {
    runner.paused = !runner.paused;
    set({ paused: runner.paused });
  },
  reset: () => {
    runner.reset();
    set({ message: null });
    get().publish();
  },
  flyMission: () => {
    const { dockId, stationId } = get().selection;
    const r = engine.dispatch({ type: 'FLY_MISSION', fromDockId: dockId, toStationId: stationId });
    set({ message: r.ok ? { text: `${r.droneId} 배정`, ok: true } : { text: r.reason, ok: false } });
    get().publish();
  },
  createOrder: () => {
    const r = engine.dispatch({ type: 'CREATE_ORDER' });
    set({ message: r.ok ? { text: `주문 ${r.orderId} 접수`, ok: true } : { text: r.reason, ok: false } });
    get().publish();
  },
  orderFromHousehold: (householdId, storeId) => {
    const r = engine.dispatch({ type: 'CREATE_ORDER', householdId, storeId });
    set({ message: r.ok ? { text: `주문 ${r.orderId} 접수`, ok: true } : { text: r.reason, ok: false } });
    get().publish();
    return r.ok ? (r.orderId ?? null) : null;
  },
  setPeak: (perMin) => {
    engine.dispatch({ type: 'SET_PEAK_MODE', ordersPerMin: perMin });
    get().publish();
  },
  setReservations: (enabled) => {
    engine.dispatch({ type: 'SET_RESERVATIONS', enabled });
    get().publish();
  },
  injectHazard: (spec, atSec) => {
    const r = engine.dispatch({ type: 'INJECT_HAZARD', spec, atSec });
    get().publish();
    return r.ok ? { ok: true, text: `${r.hazardId} 등록` } : { ok: false, text: r.reason };
  },
  cancelHazard: (hazardId) => {
    engine.dispatch({ type: 'CANCEL_HAZARD', hazardId });
    get().publish();
  },
  setPolicies: (policies) => {
    engine.dispatch({ type: 'SET_POLICIES', policies });
    get().publish();
  },
  setHazardSettings: (settings) => {
    engine.dispatch({ type: 'SET_HAZARD_SETTINGS', settings });
    get().publish();
  },
  setFirstMileScale: (scale) => {
    engine.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale });
    get().publish();
  },
  setBalconyShare: (share) => {
    engine.dispatch({ type: 'SET_BALCONY_SHARE', share });
    get().publish();
  },
  setFleetMode: (mode) => {
    engine.dispatch({ type: 'SET_FLEET_MODE', mode });
    // 엔진이 처음 상태로 돌아갔으므로 화면 쪽 보간·기록도 처음부터
    runner.reset();
    set({ message: null, history: [], scenario: null });
    get().publish();
  },
  runScenario: (presetId) => {
    const p = SCENARIOS.find((x) => x.id === presetId);
    if (!p) return { ok: false, text: `없는 시나리오: ${presetId}` };
    const r = engine.dispatch({ type: 'FLY_MISSION', fromDockId: p.fromDockId, toStationId: p.toStationId });
    if (!r.ok || !r.droneId) {
      const text = r.ok ? '드론을 띄우지 못했습니다' : r.reason;
      set({ message: { text, ok: false } });
      return { ok: false, text };
    }
    const snap = engine.getSnapshot();
    // 1배속은 결과까지 몇 분 걸리고 20배속은 반응을 놓치므로 5배속으로 맞춘다
    if (runner.speed !== 5) get().setSpeed(5);
    if (runner.paused) get().togglePause();
    set({
      scenario: {
        presetId,
        droneId: r.droneId,
        stage: 'LAUNCHING',
        startedAt: snap.time,
        policyLabel: snap.policies[p.kind],
        before: { ...snap.safety },
      },
    });
    get().publish();
    return { ok: true, droneId: r.droneId };
  },
  dismissToast: (key) => set((s) => ({ toasts: s.toasts.filter((t) => t.key !== key) })),
  setWeather: (weather, rampSec) => {
    engine.dispatch({ type: 'SET_WEATHER', weather, rampSec });
    get().publish();
  },
  setWeatherAuto: (on) => {
    engine.dispatch({ type: 'SET_WEATHER_AUTO', on });
    get().publish();
  },
  scheduleWeather: (inSec, weather, label) => {
    engine.dispatch({ type: 'SCHEDULE_WEATHER', at: engine.getSnapshot().time + inSec, weather, label });
    get().publish();
  },
  cancelWeather: (id) => {
    engine.dispatch({ type: 'CANCEL_WEATHER', id });
    get().publish();
  },
  publish: () => {
    const snap = engine.getSnapshot();
    tickScenario(get().scenario, snap, (scenario) => set({ scenario }));
    const log = snap.phaseLog;
    const dashboard = computeDashboard(snap.orders, snap.time);
    const stations = readStations();
    set((s) => ({
      time: snap.time,
      drones: readDrones(),
      // 로그가 바뀌었을 때만 새 배열로 (구독자 리렌더 최소화)
      phaseLog:
        s.phaseLog.length === log.length && s.phaseLog[s.phaseLog.length - 1] === log[log.length - 1]
          ? s.phaseLog
          : log.slice(),
      orders: summarizeOrders(snap.orders, dashboard, (id) => snap.kitchens.find((k) => k.storeId === id)?.dockId ?? ''),
      dashboard,
      stations,
      couriers: readCouriers(),
      history: nextHistory(
        s.history,
        snap.time,
        snap.drones,
        dashboard,
        stations,
        snap.orders.filter((o) => o.status === 'WAITING_DRONE').length,
      ),
      traffic: { ...snap.traffic },
      alerts: snap.activeAlerts.length === 0 && s.alerts.length === 0 ? s.alerts : snap.activeAlerts.slice(),
      peakOrdersPerMin: snap.peakOrdersPerMin,
      hazards: snap.hazards.map((h) => ({ ...h, position: h.position ? { ...h.position } : undefined })),
      hazardLog: s.hazardLog.length === snap.hazardLog.length && s.hazardLog.at(-1) === snap.hazardLog.at(-1) ? s.hazardLog : snap.hazardLog.slice(),
      safety: { ...snap.safety },
      policies: snap.policies,
      hazardSettings: snap.hazardSettings,
      kitchens: readKitchens(),
      runners: snap.runners.map((r) => ({
        id: r.id,
        kind: r.kind,
        storeId: r.storeId,
        phase: r.phase,
        carrying: r.orderIds.length,
        start: r.startStep * defaultConfig.time.fixedDtSec,
        end: r.endStep * defaultConfig.time.fixedDtSec,
      })),
      firstMileScale: snap.firstMileScale,
      fleetMode: snap.fleetMode,
      platform: { ...snap.platform },
      opsSuspended: snap.opsSuspended,
      fleetSize: snap.fleetSize,
      balcony: s.balcony.share === snap.balcony.share && s.balcony.fallbacks === snap.balcony.fallbacks && s.balcony.unreachable === snap.balcony.unreachable ? s.balcony : { ...snap.balcony },
      balconies: nextBalconies(s.balconies, snap.orders, snap.time),
      // 새 기록이 생기거나 진행 중인 위반의 거리·끝 시각이 바뀌면 새 배열
      incidents: incidentKey(s.incidents) === incidentKey(snap.incidents) ? s.incidents : snap.incidents.map((i) => ({ ...i })),
      fleet: s.fleet.loansStarted === snap.fleet.loansStarted && s.fleet.loansDone === snap.fleet.loansDone && s.fleet.returnsDone === snap.fleet.returnsDone && s.fleet.sharedOrders === snap.fleet.sharedOrders ? s.fleet : { ...snap.fleet },
      toasts: nextToasts(s.toasts, s.hazardLog, snap.hazardLog),
      weather: { ...snap.weather, forecasts: [...snap.weather.forecasts] },
      riders: { ...snap.riders },
    }));
  },
}));
