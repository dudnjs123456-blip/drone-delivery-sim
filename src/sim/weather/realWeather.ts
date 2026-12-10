/**
 * 실제 날씨 재생: 기상청 대구 ASOS 관측(또는 LDPS 예보)을 시간 단위로 엔진 날씨로 옮긴다.
 *
 * - 평균풍·풍향·기온·강수: 관측값 그대로 (예보 재생이면 LDPS 하루 전 발표, 풍속은 분위수 보정 가능)
 * - 돌풍 세기: 관측 돌풍이 없어(공공데이터포털 키 필요) 두 가지 중 고른다
 *     'urban' (기본) — 도시 지형의 전형적인 돌풍 계수 1.9 (WMO 지침의 거친 지형 값 근처)
 *     'model' — LDPS 예보 돌풍/평균풍 비율을 엔진 돌풍 세기로 역산. 모델 진단 돌풍이라 과대 경향
 *               (중앙값 2.45, 약한 바람에서는 3에 붙음) — 보수적인 쪽
 * - 시정: 관측이 없어 LDPS 예보 시정, 강수가 있으면 강수량으로 줄인다
 */
import type { WeatherState } from '../wind/weather';
import { applyQuantileMap } from './verify';
import { gustinessFromFactor } from './gust';

export interface RealWeatherData {
  station: { name: string };
  /** 첫 시각 (KST, "YYYY-MM-DDTHH:00") — 이후 1시간 간격 */
  start: string;
  hours: number;
  source: Record<string, string>;
  qmapLdpsD1: [number, number][];
  ws: (number | null)[];
  wd: (number | null)[];
  temp: (number | null)[];
  prcp: (number | null)[];
  fws: (number | null)[];
  fwd: (number | null)[];
  fgust: (number | null)[];
  fprcp: (number | null)[];
  fvisKm: (number | null)[];
}

export type RealSource = 'obs' | 'fcst' | 'fcst-qm';
export type GustMode = 'model' | 'urban';

export interface RealWeatherSpec {
  /** "YYYY-MM-DD" (KST) */
  date: string;
  /** 시작 시각 0~23 (KST) */
  startHour: number;
  /** 'obs' 관측(실제 일어난 날씨), 'fcst' 하루 전 LDPS 예보, 'fcst-qm' 분위수 보정한 예보 */
  source?: RealSource;
  /** 기본 'urban' */
  gust?: GustMode;
}

export const URBAN_GUST_FACTOR = 1.9;
const SOURCE_LABEL: Record<RealSource, string> = { obs: '관측', fcst: 'LDPS 예보', 'fcst-qm': 'LDPS 예보(보정)' };

const ms = (t: string) => Date.parse(`${t.length === 10 ? `${t}T00:00` : t}:00Z`);

export function hourIndex(data: RealWeatherData, date: string, hour: number): number {
  const i = (ms(date) - ms(data.start)) / 3_600_000 + hour;
  return Number.isInteger(i) && i >= 0 && i < data.hours ? i : -1;
}

export function hourLabel(data: RealWeatherData, i: number): string {
  return new Date(ms(data.start) + i * 3_600_000).toISOString().slice(0, 13).replace('T', ' ') + '시';
}

/** 자료가 있는 날짜 목록 (KST, 24시간 다 있는 날만) */
export function availableDates(data: RealWeatherData): string[] {
  const out: string[] = [];
  const first = ms(data.start);
  const startHour = new Date(first).getUTCHours();
  for (let i = startHour === 0 ? 0 : 24 - startHour; i + 24 <= data.hours; i += 24) {
    out.push(new Date(first + i * 3_600_000).toISOString().slice(0, 10));
  }
  return out;
}

/** 강수 → 시정 (m): 대략 Koschmieder 경험식, 비 1mm/h ≈ 10km, 10mm/h ≈ 2.5km */
function visFromRain(rainMmH: number): number {
  return rainMmH <= 0.05 ? 20000 : Math.min(20000, Math.max(800, 10000 * rainMmH ** -0.6));
}

/** 시간 하나를 엔진 날씨로. 자료가 빠진 칸은 null (예보 → 관측 → 기본값 순으로 메운다). */
export function weatherAtIndex(data: RealWeatherData, i: number, source: RealSource = 'obs', gust: GustMode = 'urban'): WeatherState | null {
  if (i < 0 || i >= data.hours) return null;
  const obs = source === 'obs';
  let ws = obs ? (data.ws[i] ?? data.fws[i]) : (data.fws[i] ?? data.ws[i]);
  if (ws == null) return null;
  if (source === 'fcst-qm' && data.fws[i] != null) ws = applyQuantileMap(data.qmapLdpsD1, data.fws[i]!);
  const wd = (obs ? (data.wd[i] ?? data.fwd[i]) : (data.fwd[i] ?? data.wd[i])) ?? 270;
  const rain = Math.max(0, (obs ? data.prcp[i] : data.fprcp[i]) ?? 0);

  let factor = URBAN_GUST_FACTOR;
  if (gust === 'model' && data.fgust[i] != null && (data.fws[i] ?? 0) >= 1.5) {
    // 약한 바람에서는 비율이 크게 튀므로 1.5m/s 이상일 때만 쓰고, 1.2~3 으로 자른다
    factor = Math.min(3, Math.max(1.2, data.fgust[i]! / data.fws[i]!));
  }
  const visFcst = data.fvisKm[i] == null ? 20000 : data.fvisKm[i]! * 1000;
  return {
    windFromDeg: wd,
    windMeanMs: Math.max(0, ws),
    gustiness: Math.round(gustinessFromFactor(factor) * 100) / 100,
    rainMmH: rain,
    tempC: data.temp[i] ?? 15,
    visibilityM: Math.round(Math.min(visFcst, visFromRain(rain))),
  };
}

export interface ReplayStep {
  /** 재생 시작으로부터 몇 초 뒤 (0, 3600, 7200, …) */
  atSec: number;
  label: string;
  state: WeatherState;
}

/** spec 시각부터 hours 시간 동안의 시간별 날씨. 자료가 없으면 빈 배열. */
export function replaySteps(data: RealWeatherData, spec: RealWeatherSpec, hours: number): ReplayStep[] {
  const src = spec.source ?? 'obs';
  const i0 = hourIndex(data, spec.date, spec.startHour);
  if (i0 < 0) return [];
  const out: ReplayStep[] = [];
  for (let k = 0; k < hours; k++) {
    const st = weatherAtIndex(data, i0 + k, src, spec.gust ?? 'urban');
    if (!st) continue;
    out.push({
      atSec: k * 3600,
      label: `${hourLabel(data, i0 + k)} ${SOURCE_LABEL[src]} · ${st.windMeanMs.toFixed(1)}m/s ${Math.round(st.windFromDeg)}°${st.rainMmH > 0 ? ` 비 ${st.rainMmH}mm` : ''}`,
      state: st,
    });
  }
  return out;
}

/** 날짜별 요약 (낮 9~21시): 최대 평균풍·강수 합 — 실험 날짜 고르기용 */
export function daySummaries(data: RealWeatherData): { date: string; maxWs: number; meanWs: number; rainMm: number }[] {
  return availableDates(data).map((date) => {
    let maxWs = 0;
    let sum = 0;
    let cnt = 0;
    let rainMm = 0;
    for (let h = 9; h <= 21; h++) {
      const i = hourIndex(data, date, h);
      const w = data.ws[i];
      if (w != null) {
        maxWs = Math.max(maxWs, w);
        sum += w;
        cnt++;
      }
      rainMm += data.prcp[i] ?? 0;
    }
    return { date, maxWs, meanWs: cnt ? sum / cnt : 0, rainMm: Math.round(rainMm * 10) / 10 };
  });
}

/** 가장 바람이 강했던 시각 (낮 9~21시) */
export function windiestHour(data: RealWeatherData, date: string): number {
  let best = 12;
  let bestWs = -1;
  for (let h = 9; h <= 21; h++) {
    const w = data.ws[hourIndex(data, date, h)] ?? -1;
    if (w > bestWs) {
      bestWs = w;
      best = h;
    }
  }
  return best;
}
