import { afterEach, describe, expect, it, vi } from 'vitest';
import { kmaBaseTime, kmaItems, latLonToGrid, liveToWeather, parseKmaRain, parseOpenMeteo, parseUltraSrtFcst, parseUltraSrtNcst, secondsUntil } from './live';

describe('기상청 격자·기준 시각', () => {
  it('위경도 → 동네예보 격자 (기상청 격자표 값)', () => {
    expect(latLonToGrid(37.5665, 126.978)).toEqual({ nx: 60, ny: 127 }); // 서울 중구
    expect(latLonToGrid(35.869, 128.5958)).toEqual({ nx: 89, ny: 90 }); // 대구 중구 동성로
    expect(latLonToGrid(35.1796, 129.0756)).toEqual({ nx: 98, ny: 76 }); // 부산
  });

  it('실황은 40분, 예보는 45분 이후 그 시각, 전이면 한 시간 앞 (KST, 자정 넘김)', () => {
    // 2026-12-10 15:41 KST = 06:41 UTC
    expect(kmaBaseTime(new Date('2026-12-10T06:41:00Z'), 'ncst')).toEqual({ baseDate: '20261210', baseTime: '1500' });
    expect(kmaBaseTime(new Date('2026-12-10T06:41:00Z'), 'fcst')).toEqual({ baseDate: '20261210', baseTime: '1430' });
    expect(kmaBaseTime(new Date('2026-12-10T06:46:00Z'), 'fcst')).toEqual({ baseDate: '20261210', baseTime: '1530' });
    // 00:10 KST → 전날 23시
    expect(kmaBaseTime(new Date('2026-12-09T15:10:00Z'), 'ncst')).toEqual({ baseDate: '20261209', baseTime: '2300' });
  });
});

describe('기상청 응답 해석', () => {
  const ok = (item: unknown[]) => ({ response: { header: { resultCode: '00', resultMsg: 'NORMAL_SERVICE' }, body: { items: { item } } } });

  it('오류 코드는 예외', () => {
    expect(() => kmaItems({ response: { header: { resultCode: '03', resultMsg: 'NO_DATA' } } })).toThrow(/NO_DATA/);
    expect(() => kmaItems('<xml/>')).toThrow();
  });

  it('강수 문자열', () => {
    expect(parseKmaRain('강수없음')).toBe(0);
    expect(parseKmaRain('1mm 미만')).toBe(0.5);
    expect(parseKmaRain('2.0mm')).toBe(2);
    expect(parseKmaRain('30.0~50.0mm')).toBe(40);
    expect(parseKmaRain('50.0mm 이상')).toBe(50);
    expect(parseKmaRain(undefined)).toBe(0);
  });

  it('초단기실황: 풍속·풍향·기온·강수, 결측값은 기본값', () => {
    const base = { baseDate: '20261210', baseTime: '1500', nx: 89, ny: 90 };
    const p = parseUltraSrtNcst(
      kmaItems(
        ok([
          { ...base, category: 'T1H', obsrValue: '7.5' },
          { ...base, category: 'RN1', obsrValue: '0' },
          { ...base, category: 'VEC', obsrValue: '285' },
          { ...base, category: 'WSD', obsrValue: '2.3' },
          { ...base, category: 'REH', obsrValue: '-998.9' },
        ]),
      ),
    );
    expect(p).toMatchObject({ time: '2026-12-10T15:00', windMs: 2.3, windFromDeg: 285, tempC: 7.5, rainMmH: 0, gustMs: null });
  });

  it('초단기예보: 시각별로 묶어 정렬', () => {
    const it2 = (t: string, c: string, v: string) => ({ baseDate: '20261210', baseTime: '1530', fcstDate: '20261210', fcstTime: t, category: c, fcstValue: v });
    const f = parseUltraSrtFcst([it2('1700', 'WSD', '3'), it2('1600', 'WSD', '2'), it2('1600', 'VEC', '90'), it2('1600', 'RN1', '1.0mm'), it2('1700', 'T1H', '6')]);
    expect(f.map((x) => x.time)).toEqual(['2026-12-10T16:00', '2026-12-10T17:00']);
    expect(f[0]).toMatchObject({ windMs: 2, windFromDeg: 90, rainMmH: 1 });
    expect(f[1]).toMatchObject({ windMs: 3, tempC: 6 });
  });

  it('Open-Meteo: 지금 + 그 뒤 시각만', () => {
    const r = parseOpenMeteo({
      current: { time: '2026-12-10T15:30', wind_speed_10m: 1.1, wind_direction_10m: 275, wind_gusts_10m: 3.8, temperature_2m: 7.5, precipitation: 0, visibility: 12880 },
      hourly: { time: ['2026-12-10T15:00', '2026-12-10T16:00'], wind_speed_10m: [1.1, 1], wind_direction_10m: [280, 264], wind_gusts_10m: [3.9, 3.6], temperature_2m: [7.4, 7.5], precipitation: [0, 0.2], visibility: [12000, null] },
    });
    expect(r.now).toMatchObject({ windMs: 1.1, gustMs: 3.8, visibilityM: 12880 });
    expect(r.next.map((p) => p.time)).toEqual(['2026-12-10T16:00']);
    expect(r.next[0]).toMatchObject({ rainMmH: 0.2, visibilityM: null });
  });
});

describe('실시간 → 엔진 날씨', () => {
  const p = { time: '2026-12-10T15:00', windMs: 4, windFromDeg: 300, gustMs: null, tempC: 5, rainMmH: 0, visibilityM: null };
  it('돌풍이 없으면 도시 전형 1.9, 있으면 비율', () => {
    expect(liveToWeather(p).gustiness).toBeCloseTo(0.55, 1);
    expect(liveToWeather({ ...p, gustMs: 4 * 2.76 }).gustiness).toBeCloseTo(1, 1);
    // 약한 바람의 돌풍 비율은 쓰지 않는다
    expect(liveToWeather({ ...p, windMs: 1, gustMs: 4 }).gustiness).toBeCloseTo(0.55, 1);
  });
  it('비가 오면 시정이 줄고, 값이 그대로 들어간다', () => {
    const w = liveToWeather({ ...p, rainMmH: 10 });
    expect(w).toMatchObject({ windFromDeg: 300, windMeanMs: 4, tempC: 5, rainMmH: 10 });
    expect(w.visibilityM).toBeLessThan(3000);
  });
  it('예보 시각까지 남은 초', () => {
    expect(secondsUntil('2026-12-10T06:30:00Z', '2026-12-10T16:00')).toBe(1800);
    expect(secondsUntil('2026-12-10T08:00:00Z', '2026-12-10T16:00')).toBe(0);
  });
});

describe('/api/weather/live', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('키가 없으면 Open-Meteo 로 대신하고 알린다, 잘못된 위치는 400', async () => {
    vi.stubEnv('KMA_SERVICE_KEY', '');
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(async () => new Response(JSON.stringify({ current: { time: '2026-12-10T15:30', wind_speed_10m: 2, wind_direction_10m: 90 }, hourly: { time: [] } })));
    vi.stubGlobal('fetch', fetchMock);
    const { GET } = await import('../../app/api/weather/live/route');
    const r = await GET(new Request('http://x/api/weather/live?lat=35.869&lon=128.5958'));
    const j = await r.json();
    expect(j.provider).toBe('open-meteo');
    expect(j.warning).toMatch(/KMA_SERVICE_KEY/);
    expect(j.now.windMs).toBe(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain('api.open-meteo.com');
    expect((await GET(new Request('http://x/api/weather/live?lat=10&lon=10'))).status).toBe(400);
  });

  it('키가 있으면 기상청 실황·예보를 격자로 부른다', async () => {
    vi.stubEnv('KMA_SERVICE_KEY', 'abc+def==');
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: string) => {
        urls.push(u);
        const item = u.includes('Ncst')
          ? [{ baseDate: '20261210', baseTime: '1500', category: 'WSD', obsrValue: '3.1' }]
          : [{ baseDate: '20261210', baseTime: '1430', fcstDate: '20261210', fcstTime: '1600', category: 'WSD', fcstValue: '4' }];
        return new Response(JSON.stringify({ response: { header: { resultCode: '00' }, body: { items: { item } } } }));
      }),
    );
    vi.resetModules();
    const { GET } = await import('../../app/api/weather/live/route');
    const j = await (await GET(new Request('http://x/api/weather/live?lat=37.5665&lon=126.978'))).json();
    expect(j.provider).toBe('kma');
    expect(j.grid).toEqual({ nx: 60, ny: 127 });
    expect(j.now.windMs).toBe(3.1);
    expect(j.next[0].windMs).toBe(4);
    expect(urls.every((u) => u.includes('nx=60&ny=127') && u.includes('serviceKey=abc%2Bdef%3D%3D'))).toBe(true);
  });
});
