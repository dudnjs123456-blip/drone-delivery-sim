/**
 * 시뮬레이션의 모든 수치는 이 파일 한 곳에서 관리한다.
 * 단위: 미터(m), 초(s). km/h 는 표시·입력용이며 내부 계산 전에 m/s 로 변환한다.
 */

import type { FleetMode } from './types';

export interface KitchenProfile {
  /** 조리 시간 범위 (s) */
  cookMinSec: number;
  cookMaxSec: number;
  /** 동시에 조리할 수 있는 주문 수 (화구·튀김기·오븐 수) */
  maxCooking: number;
  /** 포장 시간 범위 (s) */
  packMinSec: number;
  packMaxSec: number;
  /** 동시에 포장하는 인원 */
  packers: number;
  /** 도크까지 나르는 직원 수 */
  runners: number;
  /** 직원 한 명이 한 번에 나르는 주문 수 */
  runnerCapacity: number;
}

export interface SimConfig {
  time: {
    /** 고정 타임스텝 (s) */
    fixedDtSec: number;
    /** 선택 가능한 배속 */
    speedOptions: readonly number[];
    /** 한 렌더 프레임에서 처리할 최대 스텝 수 (느린 기기에서 폭주 방지) */
    maxStepsPerFrame: number;
  };
  drone: {
    cruiseSpeedKmh: number;
    /** 바람을 거슬러 낼 수 있는 최대 대기 속도 (순항 속도보다 크다) */
    maxAirspeedKmh: number;
    maxAccelMs2: number;
    climbRateMs: number;
    descentRateMs: number;
    maxPayloadKg: number;
    /** 무풍 기준 비행 가능 시간 (s) */
    enduranceSec: number;
    /** 풍속 1 m/s 당 배터리 소모율 증가 비율 (0.04 → 10 m/s 에서 1.4배) */
    batteryWindFactorPerMs: number;
    /** 스테이션 착륙 후 하역에 걸리는 시간 (s) */
    stationDwellSec: number;
    /** 중간 웨이포인트를 통과한 것으로 보는 반경 (m) */
    waypointAcceptM: number;
    /** 감속 계획에 쓰는 가속도 비율 (최대 가속도 대비). 1 미만이어야 추종 여유가 생긴다 */
    brakeAccelRatio: number;
    /** 급회전 웨이포인트에서 허용하는 최저 속도 비율 */
    minCornerSpeedRatio: number;
    /**
     * 경로 복원 가속도 (m/s²). 경로에서 trackFromM 이상 벗어나면 평소 가속도(maxAccelMs2)보다 크게 써서 선으로 돌아온다
     * (평소 2 m/s² 는 화물·편의를 위한 계획 값이고, 기체가 기울여 낼 수 있는 한계는 더 크다). null 이면 쓰지 않는다
     */
    trackAccelMs2: number | null;
    /** 경로 복원을 시작하는 이탈 거리 (m). 2배에서 복원 가속도를 다 쓴다 */
    trackFromM: number;
    /** 이탈한 만큼 앞보기 거리를 줄여 선으로 더 가파르게 돌아온다 */
    trackShrinkLookahead: boolean;
    /** 바람 속 꺾는 지점 감속: 돌풍에 쓸 가속도 여유 (m/s 바람당 m/s²). 0 이면 끔 */
    windCornerAccelPerMs: number;
    /** 도크 복귀 후 배터리가 이 비율 미만이면 교체한다 */
    swapBelowBattery: number;
    /** 배터리 교체 시간 (s) */
    batterySwapSec: number;
    /** 임무 배정 시 예상 소모량에 곱하는 안전 계수 */
    batterySafetyFactor: number;
    /** 임무 후에도 남아 있어야 하는 최소 배터리 비율 */
    batteryReserve: number;
    /** 바람 속 추가 예비 (순항 고도 평균 풍속 1m/s 당 배터리 비율). 대기·양보로 더 오래 떠 있는 몫 */
    windReservePerMs: number;
    /** 다른 패드에 비상착륙한 드론을 직원이 회수해 그 패드를 비우기까지 (s) */
    recoverSec: number;
  };
  altitude: {
    cruiseM: number;
    /** 한국 기본 비행 고도 제한 */
    maxM: number;
  };
  wind: {
    /** 평균 풍속(지상 10m 기준)이 이 값 이상이면 운항 중단 (m/s) */
    suspendMeanMs: number;
    /** 돌풍(지상 10m 기준)이 이 값 이상이면 운항 중단 (m/s) */
    suspendGustMs: number;
    /** 이 비율 이상이면 "주의" 로 표시 */
    cautionRatio: number;
    /** 풍속 기준 높이 (m) */
    refHeightM: number;
    /** 고도에 따른 풍속 증가 지수 (도심 0.2~0.3): U(z) = U10 · (z/10)^α */
    shearExponent: number;
    /** 돌풍 변동 시간 상수 (s) */
    gustTauSec: number;
    /** 드론마다 다른 난류의 크기 (평균 풍속 대비) */
    turbulenceRatio: number;
    /** 빌딩풍: 이 높이 이상 건물 뒤쪽에 생긴다 (m) */
    wakeMinHeightM: number;
    /** 빌딩풍 구역 길이 = 건물 높이 × 이 값 */
    wakeLengthFactor: number;
    /** 빌딩풍 구역의 최대 풍속 배율 */
    wakeAmplify: number;
    /** 빌딩풍 구역의 돌풍 배율 */
    wakeGustAmplify: number;
    /** 날씨를 바꿀 때 서서히 바뀌는 시간 (s) */
    rampSec: number;
    /**
     * 기체 한계 (경로별): 경로 위 최대 예상 돌풍(고도 시어·빌딩풍 포함)이 최대 대기 속도 × 이 비율을 넘는 경로는 쓰지 않는다.
     * null = 끔 (지상 10m 기준 운항 중단만 본다)
     */
    envelopeGustRatio: number | null;
    /** 예상 돌풍 = 평균 × (1 + 이 값 × 돌풍 세기) */
    envelopeGustPerGustiness: number;
  };
  weather: {
    /** 강수 1mm/h 당 배터리 소모 증가 비율 */
    batteryRainPerMmH: number;
    /** 기준 기온 아래 1°C 당 배터리 용량 감소 비율 */
    batteryColdPerDegC: number;
    batteryRefTempC: number;
    /** 강수 1mm/h 당 센서 거리 감소 비율 */
    sensorRainPerMmH: number;
    /** 이 시정(m) 이하부터 센서 거리가 비례해서 줄어든다 */
    sensorFullVisibilityM: number;
  };
  rider: {
    /** 라이더가 가게에 도착하기까지 (s) */
    pickupWaitSec: number;
    /** 라이더 이동 속도 (m/s) */
    speedMs: number;
    /** 문 앞 인계 (s) */
    handoffSec: number;
    /** 운항 중단 중 도크에서 이 시간 넘게 기다린 주문은 라이더로 넘긴다 (s) */
    fallbackAfterSec: number;
    /** 목적지까지 경로가 이 시간 넘게 계속 없으면 (예: 오래 가는 비행금지구역) 라이더로 넘긴다 (s) */
    noRouteAfterSec: number;
    /**
     * 이 구역에서 바로 쓸 수 있는 라이더 수. null = 무제한 (M13 까지의 모델: 배정 즉시 출발, pickupWaitSec 고정).
     * 수가 정해지면 라이더마다 위치가 있고, 비어 있는 가장 가까운 라이더가 가게 → 집을 돈다. 없으면 줄을 선다.
     */
    count: number | null;
    /** 라이더가 배정을 받고 출발하기까지 (s) — count 가 있을 때 */
    acceptSec: number;
    /** 건당 배달비 (원): 기본 + km 당 (가게 → 집 직선 × 1.3) */
    feeBaseWon: number;
    feePerKmWon: number;
  };
  /** 스테이션 → 문 앞 (라스트 마일): 단지 배송원 */
  lastMile: {
    /** 걷는 속도 (m/s) */
    walkSpeedMs: number;
    /** 직선 거리 대비 실제 보행 거리 (단지 보도·출입구 우회) */
    detourFactor: number;
    /** 엘리베이터 기다리는 시간 범위 (s) */
    elevatorWaitMinSec: number;
    elevatorWaitMaxSec: number;
    /** 엘리베이터 속도 (m/s, 중간 정차 포함 평균) */
    elevatorSpeedMs: number;
    /** 층 높이 (m) */
    floorHeightM: number;
    /** 문 앞 인계 1건 (s) */
    handoffSec: number;
    /** 같은 동으로 가는 주문을 한 번에 들고 가는 최대 수 */
    batchMax: number;
    /** 가구 발코니 도크로 드론이 바로 가져다준다 */
    balcony: {
      /** 발코니 도크가 있는 가구 비율 0~1 (화면에서 바꿀 수 있다) */
      share: number;
      /** 이 층부터 도크를 단다 (저층은 사람·나무와 가깝다) */
      minFloor: number;
      /** 진입점과 벽 사이 거리 (m). 다른 건물과는 경로 탐색 여유(10m) 이상 떨어져야 한다 */
      standoffM: number;
      /** 도크 투입 지점과 벽 사이 (m): 발코니 밖으로 내민 받침대. 돌풍에 1~2m 밀려도 벽에 닿지 않게 */
      wallOffsetM: number;
      /** 벽 모서리에서 이만큼 안쪽에만 도크를 단다 (m) */
      cornerMarginM: number;
      /** 도크에 화물을 넣는 시간 (s) */
      dropSec: number;
      /** 진입점 → 도크 접근 속도, 도크 → 진입점 후퇴 속도 (m/s). 돌풍에 밀려도 벽 앞에서 멈출 수 있게 느리게 */
      approachSpeedMs: number;
      retreatSpeedMs: number;
      /** 진입점 바람(돌풍 포함)이 이 값을 넘으면 스테이션 배송으로 돌린다 (m/s) */
      maxWindMs: number;
    };
  };
  traffic: {
    /** 드론 간 최소 이격 거리 (m). 예약 테이블 셀 크기로도 쓴다 */
    minSeparationM: number;
    /** 시간-공간 예약 테이블 사용 여부 (끄면 충돌 회피 없이 바로 출발) */
    useReservations: boolean;
    /** 예약 테이블 시간 칸 (s) */
    slotSec: number;
    /**
     * 방향별 고도 분리: [편도 고도, 복귀 고도] 후보 (m). 앞의 것부터 시도한다.
     * 편도와 복귀가 같은 고도면 같은 통로에서 정면으로 마주치므로 셀 2칸(30m) 이상 떨어뜨린다.
     * 모두 경로 탐색 고도층 위에 있어야 한다.
     */
    altitudePairsM: readonly (readonly [number, number])[];
    /** 혼잡으로 배정에 실패한 주문을 다시 시도하기까지 기다리는 시간 (s) */
    retryAfterSec: number;
    /** 바람 속 예약 공간 여유 = 기본 + 계수 × 순항고도 풍속 × (0.5 + 돌풍 세기), 최대값 (m) */
    windMarginBaseM: number;
    windMarginPerMs: number;
    windMarginMaxM: number;
    /** 비행 중 근접 회피: 최소 이격 + 이 거리 안으로 다가오면 늦게 출발한 쪽이 tacticalHoldSec 동안 멈춘다 */
    tacticalExtraM: number;
    tacticalHoldSec: number;
    /** 근접 예측 시간 (s): 이 시간 안에 가까워질 쌍을 미리 피한다 */
    tacticalLookaheadSec: number;
    /**
     * 바람 속 패드 접근 보호: ① 하강을 시작하기 전 패드 위 기둥(이격 반경)에 더 낮은 드론이 있으면 기다린다
     * ② 배터리가 바닥인 두 드론이 다가오면 배터리가 더 많은 쪽이 양보한다 (예전에는 둘 다 그대로 날았다)
     * ③ 교착 풀기: 이번 비행에서 20초 넘게 기다린 드론에게 길을 주고, 멈춰 있던 상대는 그 경로 옆으로 비켜 선다
     */
    padApproachGuard: boolean;
    /** 바람이 있을 때만 추가로 쓰는 낮은 고도 쌍 (순항 고도 바람이 기체 한계를 넘으면 낮게 난다) */
    windyAltitudePairsM: readonly (readonly [number, number])[];
    /**
     * 바람 속 지상 대기: 내 도크 패드에 내리려고 기다리는 드론이 있거나 목적지 패드에 대기 드론이 있으면
     * 패드를 잡지 않고 땅에서 기다린다 (공중 대기는 배터리를 태운다). 한 임무에서 최대 이 시간 (s), 0 = 끔
     */
    groundHoldMaxSec: number;
    /** 지상 평균 풍속이 windFlightCapFromMs 이상이면 동시에 임무 중인 드론을 이 수로 제한 (null = 제한 없음) */
    windFlightCap: number | null;
    /**
     * 바람에 밀릴 몫만큼 옆 건물과 떨어진 경로만 쓴다: 순항 구간에서 드론보다 높은 건물까지 수평 거리가
     * (경로 최대 예상 돌풍 × 이 값) m 이상이어야 한다 (null = 끔, 경로 탐색의 기본 여유만)
     */
    windSideClearancePerMs: number | null;
    windFlightCapFromMs: number;
    /** 바람이 불 때 비행 중 드론의 남은 예약을 다시 계산하는 주기 (s) */
    windRereserveSec: number;
    /** 출발 지연 후보 간격과 최대값 (s) */
    delayStepSec: number;
    maxDepartureDelaySec: number;
  };
  /** 가게 → 도크 (퍼스트 마일): 조리·포장·운반·적재 */
  kitchen: {
    /** 드론 스루: 포장대 해치 → 옥상 패드 선반 (덤웨이터) 한 번 올리는 시간 (s) */
    thruLiftSec: number;
    /** 덤웨이터 한 번에 올리는 주문 수 */
    thruLiftCapacity: number;
    /** 조리·포장·운반 시간에 곱하는 배율 (1 = 실제 시간, 0 = 즉시). 화면에서 바꿀 수 있다 */
    timeScale: number;
    /** 드론에 화물을 싣는 시간 (s). 배율과 무관 */
    loadSec: number;
    /** 가게별 기본값 */
    defaultProfile: KitchenProfile;
    /** 가게 id 별 덮어쓰기 */
    profiles: Record<string, Partial<KitchenProfile>>;
  };
  orders: {
    weightMinKg: number;
    weightMaxKg: number;
    /** 피크 모드 기본 주문 수 (건/분) */
    defaultPeakPerMin: number;
  };
  pathfinding: {
    /** 격자 수평 크기 (m) */
    cellSizeM: number;
    /** 격자 고도층 간격 (m). 순항 고도가 층 위에 오도록 맞춘다 */
    layerHeightM: number;
    /** 경로 탐색에 쓰는 최저 고도 (m) */
    minAltitudeM: number;
    /** 건물 옆면과의 최소 수평 거리 (m) */
    buildingClearanceM: number;
    /** 건물 옥상 위 최소 수직 거리 (m) */
    verticalClearanceM: number;
    /** 비행금지구역 경계 바깥 여유 (m) */
    noFlyMarginM: number;
    /** 직선 가시성 검사 샘플 간격 (m) */
    losSampleM: number;
  };
  hazards: {
    /** 기체 센서 탐지 거리 기본값 (m) */
    sensorRangeM: number;
    /** ADS-B/UTM 비협조 비행체 경보 거리 (m) */
    adsbAlertRangeM: number;
    /** 침입기가 멀어져 대기를 푸는 거리 (m) */
    intruderClearRangeM: number;
    /** 비협조 비행체 근접(NMAC) 판정 거리 (m) */
    nearMissM: number;
    /** 공중 충돌(추락) 판정 거리 (m) */
    collisionM: number;
    /** 고도 회피 폭 (m) */
    verticalAvoidM: number;
    /** 장애물 탐지 후 대기·복귀 정책의 대기 시간 (s) */
    obstacleHoldSec: number;
    /** 침입기 대기의 최대 시간 (s). 넘으면 그냥 재개한다 */
    intruderMaxHoldSec: number;
    /** 통신 두절 시 대기 후 복귀 정책의 대기 시간 (s) */
    linkLossHoldSec: number;
  };
  fleet: {
    /** 운영 방식 (화면에서 바꿀 수 있다) */
    mode: FleetMode;
    /** HUB 방식의 운용 드론 수. 도크에 순서대로 나눠 배치한다 */
    droneCount: number;
    /** 드론 스루 방식의 가게별 전속 드론 수 */
    perStore: Record<string, number>;
    /** 없는 가게의 전속 드론 수 */
    perStoreDefault: number;
    /** THRU_SHARED: 공용 도크에 두는 공유 드론 수 (도크에 나눠 배치) */
    sharedCount: number;
    /** 지원 나간 공유 드론이 이 시간 동안 할 일이 없으면 소속 도크로 돌아간다 (s) */
    loanReturnIdleSec: number;
    /** 시험 비행(FLY_MISSION) 기본 탑재 중량 (kg) */
    missionPayloadKg: number;
  };
}

export const defaultConfig: SimConfig = {
  time: {
    fixedDtSec: 0.05,
    speedOptions: [1, 5, 20],
    maxStepsPerFrame: 2000,
  },
  drone: {
    cruiseSpeedKmh: 40,
    maxAirspeedKmh: 65,
    maxAccelMs2: 2,
    climbRateMs: 3,
    descentRateMs: 3,
    maxPayloadKg: 3,
    enduranceSec: 20 * 60,
    batteryWindFactorPerMs: 0.04,
    stationDwellSec: 30,
    waypointAcceptM: 3,
    brakeAccelRatio: 0.8,
    minCornerSpeedRatio: 0.2,
    trackAccelMs2: 4,
    trackFromM: 3,
    trackShrinkLookahead: true,
    windCornerAccelPerMs: 0,
    swapBelowBattery: 0.5,
    batterySwapSec: 60,
    batterySafetyFactor: 1.25,
    batteryReserve: 0.15,
    windReservePerMs: 0,
    recoverSec: 180,
  },
  altitude: {
    cruiseM: 60,
    maxM: 150,
  },
  wind: {
    suspendMeanMs: 10,
    suspendGustMs: 15,
    cautionRatio: 0.7,
    refHeightM: 10,
    shearExponent: 0.22,
    gustTauSec: 4,
    turbulenceRatio: 0.12,
    wakeMinHeightM: 50,
    wakeLengthFactor: 2.5,
    wakeAmplify: 1.4,
    wakeGustAmplify: 2,
    rampSec: 20,
    // 경로별 기체 한계: 순항 고도 예상 돌풍 ≤ 최대 대기 속도의 85%. 6m/s 에서 약 40%, 8m/s 에서 전부 라이더로
    envelopeGustRatio: 0.85,
    envelopeGustPerGustiness: 1.5,
  },
  weather: {
    batteryRainPerMmH: 0.015,
    batteryColdPerDegC: 0.012,
    batteryRefTempC: 15,
    sensorRainPerMmH: 0.02,
    sensorFullVisibilityM: 1000,
  },
  lastMile: {
    walkSpeedMs: 1.2,
    detourFactor: 1.3,
    elevatorWaitMinSec: 10,
    elevatorWaitMaxSec: 90,
    elevatorSpeedMs: 1.5,
    floorHeightM: 3,
    handoffSec: 30,
    batchMax: 3,
    balcony: {
      share: 0.5,
      minFloor: 4,
      standoffM: 20,
      wallOffsetM: 2.5,
      cornerMarginM: 4,
      dropSec: 20,
      approachSpeedMs: 1,
      retreatSpeedMs: 2,
      maxWindMs: 7,
    },
  },
  rider: {
    pickupWaitSec: 240,
    speedMs: 5,
    handoffSec: 60,
    fallbackAfterSec: 120,
    noRouteAfterSec: 300,
    count: 4,
    acceptSec: 60,
    feeBaseWon: 3500,
    feePerKmWon: 500,
  },
  traffic: {
    minSeparationM: 15,
    useReservations: true,
    slotSec: 1,
    altitudePairsM: [
      [60, 90],
      [120, 90],
    ],
    retryAfterSec: 5,
    windMarginBaseM: 0,
    // 바람 속 예약 여유: 6m/s 시드 20개에서 0 → 1m/풍속 으로 추락 1.6→0.3, 근접 회피 정지 1745→621 (무풍에는 영향 없음)
    windMarginPerMs: 1,
    windMarginMaxM: 15,
    tacticalExtraM: 2,
    tacticalHoldSec: 3,
    tacticalLookaheadSec: 8,
    padApproachGuard: true,
    windyAltitudePairsM: [
      [30, 60],
      [40, 70],
      [50, 80],
    ],
    groundHoldMaxSec: 0,
    windFlightCap: 8,
    windSideClearancePerMs: null,
    windFlightCapFromMs: 4,
    windRereserveSec: 10,
    delayStepSec: 5,
    maxDepartureDelaySec: 180,
  },
  kitchen: {
    thruLiftSec: 30,
    thruLiftCapacity: 4,
    timeScale: 1,
    loadSec: 20,
    defaultProfile: {
      cookMinSec: 600,
      cookMaxSec: 900,
      maxCooking: 6,
      packMinSec: 40,
      packMaxSec: 90,
      packers: 1,
      runners: 1,
      runnerCapacity: 4,
    },
    profiles: {
      'store-chicken': { cookMinSec: 720, cookMaxSec: 1080, maxCooking: 10 },
      'store-pizza': { cookMinSec: 600, cookMaxSec: 900, maxCooking: 8 },
      'store-bunsik': { cookMinSec: 300, cookMaxSec: 600, maxCooking: 6 },
      'store-cafe': { cookMinSec: 120, cookMaxSec: 300, maxCooking: 3, packMinSec: 20, packMaxSec: 40 },
    },
  },
  orders: {
    weightMinKg: 0.5,
    weightMaxKg: 2.5,
    defaultPeakPerMin: 3,
  },
  pathfinding: {
    cellSizeM: 5,
    layerHeightM: 10,
    minAltitudeM: 30,
    buildingClearanceM: 10,
    verticalClearanceM: 10,
    noFlyMarginM: 5,
    losSampleM: 1,
  },
  hazards: {
    sensorRangeM: 60,
    adsbAlertRangeM: 250,
    intruderClearRangeM: 120,
    nearMissM: 20,
    collisionM: 5,
    verticalAvoidM: 30,
    obstacleHoldSec: 10,
    intruderMaxHoldSec: 90,
    linkLossHoldSec: 30,
  },
  fleet: {
    mode: 'THRU_SHARED',
    droneCount: 16,
    // 동시 조리가 많은 치킨(10)·피자(8)는 3대, 분식·카페는 2대. 전속 10 + 공유 6 = 16대 (HUB 와 같은 대수)
    perStore: { 'store-chicken': 3, 'store-pizza': 3, 'store-bunsik': 2, 'store-cafe': 2 },
    perStoreDefault: 2,
    sharedCount: 6,
    loanReturnIdleSec: 120,
    missionPayloadKg: 1.5,
  },
};
