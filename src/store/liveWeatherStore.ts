'use client';

/**
 * 실시간 날씨 동기화: 켜 두면 지도 원점 위치의 날씨를 /api/weather/live 에서 10분마다 받아 엔진 날씨로 넣고,
 * 화면 시각(해·하늘)도 지금 한국 시각에 맞춘다. 앞으로 시간별 예보는 표시만 한다
 * (시뮬레이션 배속이 실제 시간과 달라 예보를 엔진 시각에 걸면 어긋나므로, 실제 시각 기준으로 다시 받는다).
 */
import { create } from 'zustand';
import { defaultMap, MAP_ID } from '@/sim/map/defaultMap';
import { liveToWeather, type LiveWeather } from '@/sim/weather/live';
import { useSimStore } from './simStore';
import { useViewStore } from './viewStore';

export const LIVE_POLL_MS = 10 * 60_000;

interface LiveWeatherStore {
  on: boolean;
  loading: boolean;
  data: LiveWeather | null;
  error: string | null;
  setOn: (on: boolean) => void;
  refresh: () => Promise<void>;
}

let timer: ReturnType<typeof setInterval> | null = null;

/** 지금 한국 시각 (0~24, 소수) */
const kstHour = () => {
  const d = new Date(Date.now() + 9 * 3_600_000);
  return d.getUTCHours() + d.getUTCMinutes() / 60;
};

export const useLiveWeatherStore = create<LiveWeatherStore>((set, get) => ({
  on: false,
  loading: false,
  data: null,
  error: null,
  setOn: (on) => {
    set({ on });
    if (timer) clearInterval(timer);
    timer = null;
    if (on) {
      void get().refresh();
      timer = setInterval(() => void get().refresh(), LIVE_POLL_MS);
    }
  },
  refresh: async () => {
    const { lat, lon } = defaultMap.origin;
    set({ loading: true });
    try {
      const res = await fetch(`/api/weather/live?lat=${lat}&lon=${lon}`, { cache: 'no-store' });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
      const data = j as LiveWeather;
      if (!get().on) return set({ loading: false });
      useSimStore.getState().setWeather(liveToWeather(data.now), 30);
      const t = useSimStore.getState().time;
      useViewStore.getState().setClock({ startHour: kstHour() - t / 3600, flowing: true });
      set({ data, error: null, loading: false });
    } catch (e) {
      set({ error: (e as Error).message, loading: false });
    }
  },
}));

/** 실제 지도(OSM)면 처음부터 켠다 */
export const LIVE_DEFAULT_ON = MAP_ID !== 'virtual' && MAP_ID !== 'virtual-city';
