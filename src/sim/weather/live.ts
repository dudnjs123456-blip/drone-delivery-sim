/**
 * 실시간 날씨 (순수 함수): 기상청 동네예보 격자 변환, 초단기실황·초단기예보 응답 해석,
 * Open-Meteo 대체 응답 해석, 엔진 날씨로 변환. 네트워크는 src/app/api/weather/live/route.ts 가 한다.
 *
 * 기상청 초단기실황(getUltraSrtNcst): 5km 격자의 매시 정각 실황 (관측 기반 분석값), 매시 40분쯤 나온다.
 * 기상청 초단기예보(getUltraSrtFcst): 앞으로 6시간 시간별 예보, 매시 45분쯤 나온다 (기준 시각 HH30).
 * 둘 다 돌풍은 없어 돌풍 세기는 도시 전형 돌풍 계수로 둔다 (realWeather 와 같음).
 */
import type { WeatherState } from '../wind/weather';
import { gustinessFromFactor } from './gust';
import { URBAN_GUST_FACTOR } from './realWeather';

/** 기상청 동네예보 격자 (Lambert Conformal Conic, 5km). 기상청 공개 변환식. */
export function latLonToGrid(lat: number, lon: number): { nx: number; ny: number } {
  const RE = 6371.00877 / 5.0; // 지구 반경 / 격자 간격
  const DEG = Math.PI / 180;
  const slat1 = 30 * DEG;
  const slat2 = 60 * DEG;
  const olon = 126 * DEG;
  const olat = 38 * DEG;
  let sn = Math.tan(Math.PI * 0.25 + slat2 * 0.5) / Math.tan(Math.PI * 0.25 + slat1 * 0.5);
  sn = Math.log(Math.cos(slat1) / Math.cos(slat2)) / Math.log(sn);
  let sf = Math.tan(Math.PI * 0.25 + slat1 * 0.5);
  sf = (sf ** sn * Math.cos(slat1)) / sn;
  const ro = (RE * sf) / Math.tan(Math.PI * 0.25 + olat * 0.5) ** sn;
  const ra = (RE * sf) / Math.tan(Math.PI * 0.25 + lat * DEG * 0.5) ** sn;
  let theta = lon * DEG - olon;
  if (theta > Math.PI) theta -= 2 * Math.PI;
  if (theta < -Math.PI) theta += 2 * Math.PI;
  theta *= sn;
  return { nx: Math.floor(ra * Math.sin(theta) + 43 + 0.5), ny: Math.floor(ro - ra * Math.cos(theta) + 136 + 0.5) };
}

/** UTC 시각 → KST 부품 */
function kst(now: Date) {
  const d = new Date(now.getTime() + 9 * 3_600_000);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), date: d };
}
const ymd = (d: Date) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;

/**
 * 요청할 기준 시각 (KST). 실황은 매시 40분 이후 그 시 정각, 예보는 45분 이후 그 시 30분.
 * 그 전이면 한 시간 앞 것을 쓴다.
 */
export function kmaBaseTime(now: Date, kind: 'ncst' | 'fcst'): { baseDate: string; baseTime: string } {
  const k = kst(now);
  const ready = kind === 'ncst' ? 40 : 45;
  const t = new Date(k.date.getTime() - (k.mi < ready ? 3_600_000 : 0));
  return { baseDate: ymd(t), baseTime: `${String(t.getUTCHours()).padStart(2, '0')}${kind === 'ncst' ? '00' : '30'}` };
}

export interface LivePoint {
  /** KST "YYYY-MM-DDTHH:MM" */
  time: string;
  windMs: number;
  windFromDeg: number;
  /** 순간 돌풍 (m/s) — 기상청 초단기 자료에는 없다 */
  gustMs: number | null;
  tempC: number | null;
  rainMmH: number;
  visibilityM: number | null;
}

export interface LiveWeather {
  provider: 'kma' | 'open-meteo';
  /** 화면 표시용 출처 */
  providerLabel: string;
  lat: number;
  lon: number;
  grid?: { nx: number; ny: number };
  /** 지금 (실황) */
  now: LivePoint;
  /** 앞으로 시간별 예보 (지금 이후 정각들) */
  next: LivePoint[];
  /** 대체 사용 등 알릴 것 */
  warning?: string;
  /** 서버가 받은 시각 (ISO) */
  fetchedAt: string;
}

interface KmaItem {
  category: string;
  obsrValue?: string;
  fcstValue?: string;
  baseDate?: string;
  baseTime?: string;
  fcstDate?: string;
  fcstTime?: string;
}

/** 기상청 응답 본문 → item 배열. 오류 코드면 예외 (메시지에 기상청 결과 메시지). */
export function kmaItems(body: unknown): KmaItem[] {
  const res = (body as { response?: { header?: { resultCode?: string; resultMsg?: string }; body?: { items?: { item?: KmaItem[] } } } })?.response;
  const code = res?.header?.resultCode;
  if (code !== '00') throw new Error(`기상청 응답 오류 ${code ?? '?'}: ${res?.header?.resultMsg ?? '형식이 다름'}`);
  return res?.body?.items?.item ?? [];
}

/** 기상청 강수량 문자열 → mm/h ("강수없음", "1mm 미만", "1.0mm", "30.0~50.0mm", "50.0mm 이상") */
export function parseKmaRain(v: string | undefined): number {
  if (!v) return 0;
  const s = v.trim();
  if (s === '강수없음' || s === '-' || s === '') return 0;
  if (s.includes('미만')) return 0.5;
  const nums = s.match(/[\d.]+/g)?.map(Number) ?? [];
  if (!nums.length) return 0;
  return nums.length >= 2 ? (nums[0] + nums[1]) / 2 : nums[0];
}

const kmaTime = (date: string, time: string) => `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${time.slice(0, 2)}:${time.slice(2, 4)}`;

/** 초단기실황 → 지금 */
export function parseUltraSrtNcst(items: KmaItem[]): LivePoint {
  const v = (c: string) => {
    const x = items.find((i) => i.category === c)?.obsrValue;
    const n = x == null ? NaN : Number(x);
    return Number.isFinite(n) && n > -900 && n < 900 ? n : null; // -998.9 등 결측
  };
  const first = items[0];
  return {
    time: first?.baseDate && first.baseTime ? kmaTime(first.baseDate, first.baseTime) : '',
    windMs: v('WSD') ?? 0,
    windFromDeg: v('VEC') ?? 270,
    gustMs: null,
    tempC: v('T1H'),
    rainMmH: Math.max(0, v('RN1') ?? 0),
    visibilityM: null,
  };
}

/** 초단기예보 → 시간별 (예보 시각 순) */
export function parseUltraSrtFcst(items: KmaItem[]): LivePoint[] {
  const byT = new Map<string, Map<string, string>>();
  for (const i of items) {
    if (!i.fcstDate || !i.fcstTime || i.fcstValue == null) continue;
    const t = kmaTime(i.fcstDate, i.fcstTime);
    if (!byT.has(t)) byT.set(t, new Map());
    byT.get(t)!.set(i.category, i.fcstValue);
  }
  return [...byT.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([time, m]) => ({
      time,
      windMs: Number(m.get('WSD') ?? 0),
      windFromDeg: Number(m.get('VEC') ?? 270),
      gustMs: null,
      tempC: m.has('T1H') ? Number(m.get('T1H')) : null,
      rainMmH: parseKmaRain(m.get('RN1')),
      visibilityM: null,
    }));
}

/** Open-Meteo forecast 응답 (current + hourly, m/s, Asia/Seoul) → 지금·다음 시간들 */
export function parseOpenMeteo(j: {
  current?: Record<string, number | string | null>;
  hourly?: Record<string, (number | string | null)[]>;
}): { now: LivePoint; next: LivePoint[] } {
  const c = j.current ?? {};
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const now: LivePoint = {
    time: String(c.time ?? ''),
    windMs: num(c.wind_speed_10m) ?? 0,
    windFromDeg: num(c.wind_direction_10m) ?? 270,
    gustMs: num(c.wind_gusts_10m),
    tempC: num(c.temperature_2m),
    rainMmH: Math.max(0, num(c.precipitation) ?? 0),
    visibilityM: num(c.visibility),
  };
  const h = j.hourly ?? {};
  const times = (h.time ?? []) as string[];
  const next = times
    .map((time, i) => ({
      time,
      windMs: num(h.wind_speed_10m?.[i]) ?? 0,
      windFromDeg: num(h.wind_direction_10m?.[i]) ?? 270,
      gustMs: num(h.wind_gusts_10m?.[i]),
      tempC: num(h.temperature_2m?.[i]),
      rainMmH: Math.max(0, num(h.precipitation?.[i]) ?? 0),
      visibilityM: num(h.visibility?.[i]),
    }))
    .filter((p) => p.time > now.time);
  return { now, next };
}

/** 실시간 한 점 → 엔진 날씨. 돌풍이 있으면 돌풍/평균 비율(1.2~3), 없으면 도시 전형 1.9. */
export function liveToWeather(p: LivePoint): WeatherState {
  let factor = URBAN_GUST_FACTOR;
  if (p.gustMs != null && p.windMs >= 1.5) factor = Math.min(3, Math.max(1.2, p.gustMs / p.windMs));
  const visRain = p.rainMmH <= 0.05 ? 20000 : Math.min(20000, Math.max(800, 10000 * p.rainMmH ** -0.6));
  return {
    windFromDeg: p.windFromDeg,
    windMeanMs: Math.max(0, p.windMs),
    gustiness: Math.round(gustinessFromFactor(factor) * 100) / 100,
    rainMmH: p.rainMmH,
    tempC: p.tempC ?? 15,
    visibilityM: Math.round(Math.min(p.visibilityM ?? 20000, visRain)),
  };
}

/** 지금 시각(KST "HH:MM")에서 예보 시각까지 남은 초 (음수면 0) */
export function secondsUntil(nowIso: string, kstTime: string): number {
  const now = Date.parse(nowIso);
  const t = Date.parse(`${kstTime}:00+09:00`);
  return Math.max(0, Math.round((t - now) / 1000));
}
