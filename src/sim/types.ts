/**
 * 핵심 도메인 타입.
 * 좌표계: ENU (x = 동, y = 북, z = 위), 단위 m. 시각은 시뮬레이션 시작 후 경과 초.
 * 이 파일은 렌더링 라이브러리에 의존하지 않는다.
 */

// ── 공통 ──
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}
export type Vec2Tuple = [number, number];

// ── 지도 (src/data/map.json) ──
export interface MapData {
  version: 1;
  name?: string;
  /** 실제 지도 출처 표시 (예: © OpenStreetMap contributors (ODbL)) */
  attribution?: string;
  /** 화면 장식(시뮬레이션에는 쓰지 않음): 도로·물·공원·나무. 없으면 화면이 건물 배치에서 만들어 그린다 */
  roads?: MapRoad[];
  areas?: MapArea[];
  trees?: Vec2Tuple[];
  /** 불러올 때 빈 블록에 도심·산업 건물을 자동 배치한다 (cityFill) */
  fillCity?: { seed?: number; maxBuildings?: number };
  /** ENU 원점의 위경도. 브이월드 등 실제 데이터로 교체할 때 변환 기준점 */
  origin: { lat: number; lon: number };
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  buildings: Building[];
  stores: Store[];
  docks: Dock[];
  stations: Station[];
  noFlyZones: NoFlyZone[];
}

export type BuildingKind = 'APARTMENT' | 'COMMERCIAL' | 'INDUSTRIAL';

/** 도로 (중심선, 폭) — 화면 장식 */
export interface MapRoad {
  kind: 'major' | 'minor' | 'service' | 'path';
  widthM: number;
  points: Vec2Tuple[];
}

/** 땅 덮개 — 화면 장식 */
export interface MapArea {
  kind: 'water' | 'park' | 'parking' | 'plaza';
  polygon: Vec2Tuple[];
}

export interface Building {
  id: string;
  kind: BuildingKind;
  name?: string;
  /** 바닥 다각형 (x, y). 반시계 방향. 로더가 시계 방향 입력을 정규화한다 */
  footprint: Vec2Tuple[];
  /** 지면(z=0)부터 옥상까지 높이 */
  heightM: number;
  /** 도심 자동 배치로 만든 건물 (실제 데이터에 없던 건물, 비행 판정에는 포함) */
  generated?: boolean;
}

/** 음식이 출발하는 가게 */
export interface Store {
  id: string;
  name?: string;
  buildingId: string;
  position: Vec3;
  /** 음식을 싣는 도크 */
  dockId: string;
  /** 가게 → 도크 도보 이동 시간 (s) */
  walkToDockSec: number;
  /** 드론 스루 운영 때 쓰는 가게 전용 도크 (주방 해치와 연결된 옥상 패드) */
  thruDockId?: string;
}

/**
 * 드론 운영 방식
 * - HUB: 모든 드론이 공용 도크에 있고, 직원이 음식을 도크까지 나른다 (기존)
 * - THRU: 드론 스루 — 가게마다 전속 드론, 주방 해치에서 바로 패드로 올린다
 * - THRU_SHARED: 드론 스루 + 바쁜 가게에 공용 도크의 공유 드론을 보낸다
 */
export type FleetMode = 'HUB' | 'THRU' | 'THRU_SHARED';

/** HUB: 공용 도크 드론, STORE: 가게 전속, SHARED: 공용 기지 소속이지만 가게로 지원 나가는 드론 */
export type DroneRole = 'HUB' | 'STORE' | 'SHARED';

/** 상가 옥상 이륙 도크 */
export interface Dock {
  id: string;
  name?: string;
  /** HUB: 공용 도크(기본), THRU: 가게 전용 드론 스루 도크 */
  kind?: 'HUB' | 'THRU';
  /** THRU 도크의 가게 */
  storeId?: string;
  /** 드론 스루 운영 때 공용 도크가 쓰는 패드 수 (같은 옥상의 가게 패드와 떨어지도록 앞쪽 패드만 쓴다) */
  padsWithThru?: number;
  /** 패드·격납고 위치를 직접 지정 (x, y). 없으면 옥상 모양으로 자동 배치 */
  padsAt?: Vec2Tuple[];
  parkingAt?: Vec2Tuple[];
  /** 적재 선반 위치 (x, y). 없으면 도크 중심 옆 */
  shelfAt?: Vec2Tuple;
  buildingId: string;
  /** 도크 중심. z 는 옥상 높이와 같아야 한다 */
  position: Vec3;
  /** 이착륙 패드 수 (옥상 긴 변을 따라 배치) */
  pads: number;
  /** 격납고(대기 드론) 칸 수. 기본 9 */
  parking?: number;
}

/** 단지 내 착륙 스테이션 */
export interface Station {
  id: string;
  name?: string;
  position: Vec3;
  pads: number;
  /** 문 앞까지 배달하는 단지 배송원 수 */
  couriers: number;
  servesBuildingIds: string[];
}

/** 원기둥 형태의 비행금지구역 */
export interface NoFlyZone {
  id: string;
  name?: string;
  center: { x: number; y: number };
  radiusM: number;
  minZ: number;
  maxZ: number;
}

// ── 드론 ──
/**
 * RETURN: 스테이션 이륙부터 도크 착륙까지의 복귀 비행 전체.
 * 내부적으로 상승·순항·하강 로직을 재사용한다.
 */
export type FlightPhase =
  | 'IDLE'
  | 'TAKEOFF'
  | 'CRUISE'
  | 'DESCEND'
  | 'LANDED'
  | 'RETURN'
  /** 돌발 상황 대응으로 공중 대기 (호버링) */
  | 'HOLD'
  /** 추락 또는 비상착륙 — 회수 전까지 운용 불가 */
  | 'FAILED';

export interface Drone {
  id: string;
  phase: FlightPhase;
  position: Vec3;
  /** m/s */
  velocity: Vec3;
  headingRad: number;
  /** 남은 배터리 비율 0~1 */
  battery: number;
  payloadKg: number;
  /** 지금 돌아오는 도크 (공유 드론이 가게에 지원 나가 있으면 그 가게 도크) */
  homeDockId: string;
  /** 소속 도크 (공유 드론은 지원이 끝나면 여기로 돌아간다) */
  baseDockId: string;
  role: DroneRole;
  /** 전속이면 그 가게, 공유 드론이 지원 중이면 지원 중인 가게 */
  storeId: string | null;
  /** 다른 도크로 옮겨 가는 중이면 목적 도크 (가게 지원·복귀) */
  ferryTo: string | null;
  /** 발코니 도크 배송 중이면 표시 이름 (예: 107동 23층) */
  dropoffLabel: string | null;
  /** 관제에서 정비 입고: 새 임무를 받지 않는다 */
  grounded: boolean;
  orderId: string | null;
  /** 현재 비행의 전체 웨이포인트 (이륙·순항·하강 포함) */
  path: Vec3[];
  pathIndex: number;
  /** 현재 비행의 순항 구간 경로 탐색 정보 */
  route: RouteInfo | null;
  /** 배정되어 출발을 기다리는 경우 예정 출발 시각 */
  departAt: number | null;
  /** 배터리 교체 중이면 끝나는 시각 */
  swapUntil: number | null;
  /** 이번 비행의 순항 고도 (충돌 회피로 바뀔 수 있다) */
  cruiseAltM: number | null;
  /** 돌발 상황 표시 (예: 통신두절, 비상착륙 이동 중, 추락) */
  alert: string | null;
  /** 통신 두절 중이면 복구 시각 */
  linkLostUntil: number | null;
  /**
   * 지상 이동(격납고 → 패드, 패드 → 격납고) 표시용.
   * 시뮬레이션 위치는 이미 도착점이고, 화면만 이 구간을 따라 움직인다.
   */
  taxi: { from: Vec3; to: Vec3; start: number; end: number } | null;
  /** 돌발 상황으로 버린 원래 경로 (화면에 잠시 보여 준다) */
  ghostPath: Vec3[] | null;
  ghostUntil: number | null;
  /** 비행 중 받는 바람 영향 (지상에서는 null) */
  weather: DroneWeatherEffect | null;
}

export interface DroneWeatherEffect {
  /** 기체 위치의 바람 벡터와 크기 (m/s) */
  wind: Vec3;
  windMs: number;
  /** 진행 방향 기준 맞바람(+)/뒷바람(-), 옆바람 크기 (m/s) */
  headwindMs: number;
  crosswindMs: number;
  /** 지면 속도, 대기 속도 (수평, m/s) */
  groundSpeedMs: number;
  airSpeedMs: number;
  /** 배터리 소모 배율 (무풍·맑음 = 1) */
  drainMult: number;
  /** 계획 경로에서 벗어난 거리 (수평, m) */
  crossTrackM: number;
  /** 빌딩풍 구역 안인지 */
  inWake: boolean;
}

export interface RouteInfo {
  /** A* 격자 경로 (평활화 전, 시각화·디버그용) */
  rawPath: Vec3[];
  /** 순항 구간 길이 (m) */
  lengthM: number;
  /** 같은 고도 직선 거리 (m) */
  straightM: number;
  /** 운동 제한만 고려한 최소 순항 시간 (s) */
  estCruiseSec: number;
  expandedNodes: number;
  computeMs: number;
}

// ── 주문 ──
export type OrderStatus =
  /** 주방 대기 (화구가 비기를 기다림) */
  | 'KITCHEN_QUEUE'
  | 'COOKING'
  /** 포장 대기·포장 중 */
  | 'PACKING'
  /** 포장 완료, 직원이 나르기를 기다림 */
  | 'READY'
  | 'TO_DOCK'
  | 'WAITING_DRONE'
  /** 드론 패드에서 화물 적재 중 */
  | 'LOADING'
  | 'IN_FLIGHT'
  | 'AT_STATION'
  | 'LAST_MILE'
  | 'DELIVERED'
  /** 바람 기준 초과로 라이더에게 넘어간 주문 */
  | 'RIDER_ASSIGNED'
  /** 추락·비상착륙으로 배송 실패 */
  | 'FAILED';

export type DeliveryMode = 'DRONE' | 'RIDER';

/** 문 앞 배송 방식: 스테이션 + 단지 배송원, 또는 가구 발코니 도크로 드론이 바로 */
export type DropoffKind = 'STATION' | 'BALCONY';

/** 가구 발코니 도크 */
export interface BalconyDock {
  buildingId: string;
  floor: number;
  /** 바닥 다각형의 몇 번째 변(벽면)에 붙어 있는지 */
  side: number;
  /** 도크 투입 지점 (벽 바로 바깥, 그 층 높이) */
  point: Vec3;
  /** 진입점: 같은 높이에서 벽으로부터 standoff 만큼 떨어진 곳. 여기까지 수직으로 내려와 벽 쪽으로 다가간다 */
  approach: Vec3;
  /** 같은 벽면 진입점들의 기준점 (경로 탐색 재사용용, 벽면 가운데 앞) */
  anchor: Vec3;
  /** 벽면 잠금 키: 같은 벽면은 한 번에 한 대만 */
  facadeKey: string;
}

export interface Order {
  id: string;
  storeId: string;
  stationId: string;
  destBuildingId: string;
  weightKg: number;
  mode: DeliveryMode;
  status: OrderStatus;
  droneId: string | null;
  /** 공유(지원) 드론이 배송했는지 */
  sharedDrone?: boolean;
  /** 문 앞 배송 방식 (없으면 스테이션) */
  dropoff?: DropoffKind;
  /** 발코니 도크 배송이면 도크 */
  balcony?: BalconyDock;
  /** 주문한 집 */
  household?: { id: string; floor: number; unit: number; label: string; hasDock: boolean };
  /** 배달앱(가정)에서 들어온 주문 */
  platform?: { app: string; orderNo: string; items: string; amountWon: number; promisedAt: number };
  /** 관제에서 우선 배송 지정 */
  priority?: boolean;
  /** 관제에서 라이더로 넘기기로 함 (음식이 준비되면 넘긴다) */
  forceRider?: boolean;
  /** 각 시점의 시뮬레이션 시각(s). 구간 시간은 이 값들의 차이로 계산한다 */
  t: {
    created: number;
    cookStart?: number;
    cookDone?: number;
    packStart?: number;
    packDone?: number;
    /** 직원이 들고 출발 */
    pickedUp?: number;
    atDock?: number;
    /** 드론·예약이 확정된 시각 */
    assigned?: number;
    loadStart?: number;
    takeoff?: number;
    landed?: number;
    courierPickup?: number;
    /** 라이더 줄에 선 시각 (라이더 주문) */
    riderQueued?: number;
    /** 라이더가 가게에서 받은 시각 */
    riderPickup?: number;
    delivered?: number;
  };
}

// ── 바람 ──
export interface WindState {
  /** 기상 관례: 바람이 "불어오는" 방향 (rad, 북=0, 시계 방향) */
  fromDirRad: number;
  /** 평균 풍속 m/s */
  meanSpeed: number;
  /** 현재 돌풍 풍속 m/s (없으면 0) */
  gustSpeed: number;
}

export interface WindField {
  state(t: number): WindState;
  /** 해당 위치의 바람 벡터 (빌딩풍 증폭 포함), m/s */
  sample(pos: Vec3, t: number): Vec3;
  /** 운항 가능 여부 (평균·돌풍 기준 미만) */
  isFlyable(t: number): boolean;
}
