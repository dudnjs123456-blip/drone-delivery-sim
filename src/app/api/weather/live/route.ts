/**
 * 실시간 날씨: GET /api/weather/live?lat=35.869&lon=128.5958
 *
 * 1) 환경 변수 KMA_SERVICE_KEY (공공데이터포털 "기상청_단기예보 조회서비스" 일반 인증키)가 있으면
 *    기상청 초단기실황(지금) + 초단기예보(6시간)를 격자(nx, ny)로 받는다.
 * 2) 없거나 실패하면 Open-Meteo 예보(기상청 자료 아님)로 대신하고 warning 에 이유를 적는다.
 * 키는 서버에서만 쓰고 브라우저로 보내지 않는다. 같은 격자는 5분 동안 다시 받지 않는다.
 */
import { kmaBaseTime, kmaItems, latLonToGrid, parseOpenMeteo, parseUltraSrtFcst, parseUltraSrtNcst, type LiveWeather } from '@/sim/weather/live';

const KMA = 'https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0';
const CACHE_MS = 5 * 60_000;
const cache = new Map<string, { at: number; data: LiveWeather }>();

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000), cache: 'no-store' });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 120)}`);
  try {
    return JSON.parse(text);
  } catch {
    // 공공데이터포털은 키 오류를 XML 로 돌려준다
    const msg = text.match(/<returnAuthMsg>([^<]+)/)?.[1] ?? text.match(/<resultMsg>([^<]+)/)?.[1] ?? text.slice(0, 120);
    throw new Error(`기상청 응답이 JSON 이 아님: ${msg}`);
  }
}

function kmaUrl(op: string, key: string, base: { baseDate: string; baseTime: string }, nx: number, ny: number, rows: number) {
  // 인코딩된 키(%2B 등)를 그대로 넣었으면 다시 인코딩하지 않는다
  const k = key.includes('%') ? key : encodeURIComponent(key);
  return `${KMA}/${op}?serviceKey=${k}&pageNo=1&numOfRows=${rows}&dataType=JSON&base_date=${base.baseDate}&base_time=${base.baseTime}&nx=${nx}&ny=${ny}`;
}

async function fromKma(lat: number, lon: number, key: string, now: Date): Promise<LiveWeather> {
  const { nx, ny } = latLonToGrid(lat, lon);
  const [n, f] = await Promise.all([
    getJson(kmaUrl('getUltraSrtNcst', key, kmaBaseTime(now, 'ncst'), nx, ny, 20)),
    getJson(kmaUrl('getUltraSrtFcst', key, kmaBaseTime(now, 'fcst'), nx, ny, 100)),
  ]);
  const cur = parseUltraSrtNcst(kmaItems(n));
  return {
    provider: 'kma',
    providerLabel: `기상청 초단기실황·초단기예보 (격자 ${nx},${ny})`,
    lat,
    lon,
    grid: { nx, ny },
    now: cur,
    next: parseUltraSrtFcst(kmaItems(f)).filter((p) => p.time > cur.time),
    fetchedAt: now.toISOString(),
  };
}

async function fromOpenMeteo(lat: number, lon: number, now: Date): Promise<LiveWeather> {
  const vars = 'wind_speed_10m,wind_direction_10m,wind_gusts_10m,temperature_2m,precipitation,visibility';
  const j = (await getJson(
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=${vars}&hourly=${vars}&forecast_hours=7&wind_speed_unit=ms&timezone=Asia%2FSeoul`,
  )) as Parameters<typeof parseOpenMeteo>[0];
  return { provider: 'open-meteo', providerLabel: 'Open-Meteo 예보 (기상청 자료 아님, CC BY 4.0)', lat, lon, ...parseOpenMeteo(j), fetchedAt: now.toISOString() };
}

export async function GET(request: Request) {
  const u = new URL(request.url);
  const lat = Number(u.searchParams.get('lat'));
  const lon = Number(u.searchParams.get('lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < 32 || lat > 39.5 || lon < 124 || lon > 132) {
    return Response.json({ error: '대한민국 안의 lat, lon 이 필요합니다' }, { status: 400 });
  }
  const now = new Date();
  const g = latLonToGrid(lat, lon);
  const ck = `${g.nx},${g.ny}`;
  const hit = cache.get(ck);
  if (hit && now.getTime() - hit.at < CACHE_MS) return Response.json(hit.data);

  const key = process.env.KMA_SERVICE_KEY;
  let data: LiveWeather;
  let warning: string | undefined;
  if (key) {
    try {
      data = await fromKma(lat, lon, key, now);
    } catch (e) {
      warning = `기상청 실패, 대체 자료 사용: ${(e as Error).message}`;
    }
  } else {
    warning = '기상청 인증키(KMA_SERVICE_KEY)가 없어 Open-Meteo 예보로 대신합니다';
  }
  try {
    data ??= await fromOpenMeteo(lat, lon, now);
  } catch (e) {
    return Response.json({ error: `날씨를 받지 못했습니다: ${warning ? `${warning} / ` : ''}${(e as Error).message}` }, { status: 502 });
  }
  if (warning) data = { ...data, warning };
  cache.set(ck, { at: now.getTime(), data });
  return Response.json(data);
}
