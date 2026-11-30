/**
 * 시각 → 해 위치 (대구 위도, 11월 말 기준 단순 천문 계산). 렌더링 전용.
 * 반환: 고도(rad), 방위(rad, 북=0 시계 방향), ENU 방향 단위벡터.
 */
const LAT = (35.85 * Math.PI) / 180;
/** 11월 30일 무렵 태양 적위 */
const DECL = (-21.8 * Math.PI) / 180;

export function sunAt(hour: number): { elevation: number; azimuth: number; dir: { x: number; y: number; z: number } } {
  // 시간각: 정오 = 0, 한 시간에 15도 (남중 시각 12:30 근처로 보정)
  const H = (((hour - 12.5) * 15) * Math.PI) / 180;
  const sinEl = Math.sin(LAT) * Math.sin(DECL) + Math.cos(LAT) * Math.cos(DECL) * Math.cos(H);
  const el = Math.asin(sinEl);
  const cosAz = (Math.sin(DECL) - Math.sin(el) * Math.sin(LAT)) / (Math.cos(el) * Math.cos(LAT));
  let az = Math.acos(Math.max(-1, Math.min(1, cosAz)));
  if (H > 0) az = 2 * Math.PI - az;
  const h = Math.cos(el);
  return { elevation: el, azimuth: az, dir: { x: Math.sin(az) * h, y: Math.cos(az) * h, z: Math.sin(el) } };
}

/** 화면 시각 (0~24) */
export function hourAt(startHour: number, flowing: boolean, simSec: number): number {
  const h = flowing ? startHour + simSec / 3600 : startHour;
  return ((h % 24) + 24) % 24;
}

export function formatHour(h: number): string {
  const m = Math.floor((h % 1) * 60);
  return `${String(Math.floor(h)).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
