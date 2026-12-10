// 자동 생성 파일: npm run import-map 이 다시 쓴다. 직접 고치지 마세요.
import m_dongseongno from './dongseongno.json';
import m_suseong from './suseong.json';
import m_virtual_city from './virtual-city.json';

/** 가져온 실제 지도 (id → map.json 형식 원본). 가상 단지는 id "virtual" (src/data/map.json) */
export const MAPS: Record<string, unknown> = {
  'dongseongno': m_dongseongno,
  'suseong': m_suseong,
  'virtual-city': m_virtual_city,
};

/** 기본으로 쓸 지도 (환경 변수 NEXT_PUBLIC_MAP 이 있으면 그쪽이 먼저) */
export const ACTIVE_MAP_ID: string = 'dongseongno';
