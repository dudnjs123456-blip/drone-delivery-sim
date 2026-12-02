/**
 * 배달앱 연동(가정): 제휴 앱에서 들어오는 주문의 앱·주문번호·메뉴·금액·약속 시간, 시간대별 수요 곡선.
 * 실제 회사가 아니라 가정한 앱 A·B·C 다 (공개 화면에 실제 상표를 쓰지 않는다).
 */
import type { Rng } from '../util/rng';

export interface PlatformApp {
  id: 'A' | 'B' | 'C';
  name: string;
  /** 주문 비중 */
  share: number;
  /** 고객에게 약속한 배달 시간 (분) */
  promiseMin: number;
  color: string;
}

export const PLATFORM_APPS: PlatformApp[] = [
  { id: 'A', name: '앱 A', share: 0.6, promiseMin: 35, color: '#2ac1bc' },
  { id: 'B', name: '앱 B', share: 0.25, promiseMin: 30, color: '#2f6fed' },
  { id: 'C', name: '앱 C', share: 0.15, promiseMin: 40, color: '#f0503c' },
];

/**
 * 시간대별 주문량 (피크 = 1). 점심 11~13시, 저녁 18~20시가 가장 많고 새벽에는 거의 없다.
 * 국내 배달 주문의 일반적인 하루 흐름을 단순화한 값.
 */
const HOURLY = [0.18, 0.1, 0.06, 0.04, 0.03, 0.04, 0.08, 0.15, 0.25, 0.38, 0.62, 0.95, 1, 0.62, 0.42, 0.38, 0.5, 0.78, 1, 0.95, 0.75, 0.58, 0.45, 0.3];

export function demandFactor(hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  const i = Math.floor(h);
  const t = h - i;
  return HOURLY[i] * (1 - t) + HOURLY[(i + 1) % 24] * t;
}

/** 가게별 메뉴와 가격 (원) */
const MENUS: Record<string, [string, number][]> = {
  'store-chicken': [
    ['후라이드 1', 19000],
    ['양념 반반 1', 21000],
    ['간장치킨 1', 22000],
    ['순살 1 + 콜라', 23000],
  ],
  'store-pizza': [
    ['페퍼로니 L', 24000],
    ['콤비네이션 L', 26000],
    ['고구마 M + 스파게티', 29000],
  ],
  'store-bunsik': [
    ['떡볶이 + 순대', 14000],
    ['김밥 2 + 라면', 12000],
    ['떡튀순 세트', 17000],
  ],
  'store-cafe': [
    ['아메리카노 2', 9000],
    ['라떼 + 케이크', 12500],
    ['음료 4잔', 18000],
  ],
};

export interface PlatformInfo {
  app: PlatformApp['id'];
  /** 앱 주문번호 (예: A-240513) */
  orderNo: string;
  items: string;
  amountWon: number;
  /** 약속한 도착 시각 (시뮬레이션 s) */
  promisedAt: number;
}

export function pickApp(rng: Rng): PlatformApp {
  let r = rng.next();
  for (const a of PLATFORM_APPS) {
    if (r < a.share) return a;
    r -= a.share;
  }
  return PLATFORM_APPS[0];
}

export function makePlatformInfo(rng: Rng, storeId: string, now: number, seq: number): PlatformInfo {
  const app = pickApp(rng);
  const menu = MENUS[storeId] ?? [['메뉴 1', 15000]];
  const [items, price] = menu[rng.int(menu.length)];
  return {
    app: app.id,
    orderNo: `${app.id}-${String(240000 + seq * 7 + rng.int(7)).slice(-6)}`,
    items,
    amountWon: price + (rng.next() < 0.3 ? 3000 : 0),
    promisedAt: now + app.promiseMin * 60,
  };
}

export const appOf = (id: string) => PLATFORM_APPS.find((a) => a.id === id) ?? PLATFORM_APPS[0];
