import rawMap from '../../data/map.json';
import { ACTIVE_MAP_ID, MAPS } from '../../data/maps';
import { fillCity } from './cityFill';
import { loadMap } from './loadMap';

/**
 * 쓸 지도: 환경 변수 NEXT_PUBLIC_MAP → src/data/maps/index.ts 의 ACTIVE_MAP_ID → 가상 단지 순.
 * NEXT_PUBLIC_ 값은 빌드 때 그대로 박히므로 process.env.NEXT_PUBLIC_MAP 을 직접 써야 한다 (동적 조회는 안 된다).
 */
export const MAP_ID: string = process.env.NEXT_PUBLIC_MAP || ACTIVE_MAP_ID || 'virtual';

function pickRaw(): unknown {
  if (MAP_ID === 'virtual') return rawMap;
  const m = MAPS[MAP_ID];
  if (!m) {
    console.warn(`지도 "${MAP_ID}" 가 없습니다 (src/data/maps). 가상 단지를 씁니다`);
    return rawMap;
  }
  return m;
}

/** 지도를 검증하고, fillCity 가 켜져 있으면 빈 블록에 도심·산업 건물을 세운 뒤 다시 검증한다 */
export function prepareMap(raw: unknown) {
  const m = loadMap(raw);
  return m.fillCity ? loadMap(fillCity(m, m.fillCity)) : m;
}

/** 기본 지도. 모듈 로드 시 한 번 검증한다 */
export const defaultMap = prepareMap(pickRaw());
