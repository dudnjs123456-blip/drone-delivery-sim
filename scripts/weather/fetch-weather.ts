/**
 * 실제 날씨 데이터 받기 (키 없이).
 *
 *   npm run weather:fetch                 # 기본 2025-03-15 ~ 2025-10-15
 *   npm run weather:fetch -- --from 2025-05-01 --to 2025-06-30
 *
 * - 관측: 기상청 대구 ASOS(143) 시간자료. Meteostat 공개 자료(국제 교환망으로 받은 기상청 SYNOP)를 쓴다 (2025-10-15까지).
 *         돌풍 관측은 비어 있다. 공공데이터포털 키(KMA_SERVICE_KEY)가 있으면 기상청 API 로 바꿀 수 있다 (fetch-kma.ts).
 * - 예보: 기상청 수치모델 LDPS(국지 1.5km)·GDPS(전구 약 10km). Open-Meteo 의 과거 예보 보관(Previous Runs API)에서
 *         발표 시점별로 받는다: 당일(d0, 가장 최근 발표), 하루 전(d1), 이틀 전(d2, GDPS 만).
 *
 * 결과: data-raw/weather/daegu-<from>-<to>.json (시간별, KST)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

/** 기상청 대구 지상관측소 (ASOS 143, 동구 신암동) */
export const DAEGU_ASOS = { id: 143, wmo: 47143, name: '대구 ASOS', lat: 35.878, lon: 128.653 };

const VARS = ['wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'temperature_2m', 'precipitation', 'visibility'] as const;
type Var = (typeof VARS)[number];
const MODELS = ['kma_ldps', 'kma_gdps'] as const;
const LEADS = ['', '_previous_day1', '_previous_day2'] as const;

export interface FcstPoint {
  ws: number | null;
  wd: number | null;
  gust: number | null;
  temp: number | null;
  prcp: number | null;
  vis: number | null;
}
export interface WeatherHour {
  /** KST, 'YYYY-MM-DDTHH:00' */
  t: string;
  obs: { ws: number | null; wd: number | null; temp: number | null; prcp: number | null } | null;
  /** 모델 → 발표 시점(d0 당일, d1 하루 전, d2 이틀 전) → 값 */
  fcst: Record<string, Record<string, FcstPoint>>;
  /** GDPS 50m 풍속 (고도 시어 확인용, d0) */
  ws50: number | null;
}

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const kst = (d: Date) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 13) + ':00';

async function getJson(url: string): Promise<unknown> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(url);
    if (r.ok) return r.json();
    if (attempt === 2) throw new Error(`${r.status} ${url}`);
    await new Promise((res) => setTimeout(res, 2000 * (attempt + 1)));
  }
  throw new Error('unreachable');
}

/** Meteostat 시간자료 (UTC) → KST 시각별 관측. 풍속 km/h → m/s */
async function fetchObs(from: string, to: string): Promise<Map<string, WeatherHour['obs']>> {
  const r = await fetch(`https://bulk.meteostat.net/v2/hourly/${DAEGU_ASOS.wmo}.csv.gz`);
  if (!r.ok) throw new Error(`Meteostat ${r.status}`);
  const text = gunzipSync(Buffer.from(await r.arrayBuffer())).toString('utf8');
  const out = new Map<string, WeatherHour['obs']>();
  const num = (s: string) => (s === '' ? null : Number(s));
  for (const line of text.split('\n')) {
    // date,hour,temp,dwpt,rhum,prcp,snow,wdir,wspd,wpgt,pres,tsun,coco
    const c = line.split(',');
    if (c.length < 9) continue;
    const t = kst(new Date(`${c[0]}T${c[1].padStart(2, '0')}:00:00Z`));
    if (t < `${from}T00:00` || t > `${to}T23:00`) continue;
    const wspd = num(c[8]);
    out.set(t, { ws: wspd === null ? null : Math.round((wspd / 3.6) * 10) / 10, wd: num(c[7]), temp: num(c[2]), prcp: num(c[5]) });
  }
  return out;
}

/** 한 달씩 Previous Runs API 에서 모델·발표 시점별 예보 */
async function fetchFcst(from: string, to: string, lat: number, lon: number) {
  const hourly = [...VARS.flatMap((v) => LEADS.map((l) => `${v}${l}`)), 'wind_speed_50m'];
  const rows = new Map<string, { fcst: WeatherHour['fcst']; ws50: number | null }>();
  // 한 달 단위 구간 [s, e]
  const chunks: [string, string][] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); ) {
    const monthEnd = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
    const e = monthEnd < new Date(`${to}T00:00:00Z`) ? monthEnd : new Date(`${to}T00:00:00Z`);
    chunks.push([d.toISOString().slice(0, 10), e.toISOString().slice(0, 10)]);
    d = new Date(e.getTime() + 24 * 3600e3);
  }
  for (const [s, e] of chunks) {
    const url =
      `https://previous-runs-api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&start_date=${s}&end_date=${e}` +
      `&hourly=${hourly.join(',')}&models=${MODELS.join(',')}&wind_speed_unit=ms&timezone=GMT`;
    const d = (await getJson(url)) as { hourly: Record<string, (number | null)[]> & { time: string[] } };
    const h = d.hourly;
    h.time.forEach((utc, i) => {
      const t = kst(new Date(`${utc}:00Z`));
      const row = rows.get(t) ?? { fcst: {}, ws50: null };
      for (const m of MODELS) {
        for (const [li, l] of LEADS.entries()) {
          const get = (v: Var) => h[`${v}${l}_${m}`]?.[i] ?? null;
          const p: FcstPoint = { ws: get('wind_speed_10m'), wd: get('wind_direction_10m'), gust: get('wind_gusts_10m'), temp: get('temperature_2m'), prcp: get('precipitation'), vis: get('visibility') };
          if (p.ws === null) continue;
          (row.fcst[m] ??= {})[`d${li}`] = p;
        }
      }
      row.ws50 = h['wind_speed_50m_kma_gdps']?.[i] ?? row.ws50;
      rows.set(t, row);
    });
    process.stdout.write(`  예보 ${s} ~ ${e}
`);
  }
  return rows;
}

async function main() {
  const from = arg('from', '2025-03-15');
  const to = arg('to', '2025-10-15');
  console.log(`기상청 실측·예보 받기: ${from} ~ ${to} (${DAEGU_ASOS.name})`);
  const obs = await fetchObs(from, to);
  console.log(`  관측 ${obs.size}시간`);
  const fc = await fetchFcst(from, to, DAEGU_ASOS.lat, DAEGU_ASOS.lon);
  const hours: WeatherHour[] = [...fc.keys()]
    .filter((t) => t >= `${from}T00:00` && t <= `${to}T23:00`)
    .sort()
    .map((t) => ({ t, obs: obs.get(t) ?? null, fcst: fc.get(t)!.fcst, ws50: fc.get(t)!.ws50 }));
  const dir = join(process.cwd(), 'data-raw', 'weather');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `daegu-${from}-${to}.json`);
  writeFileSync(
    file,
    JSON.stringify({
      station: DAEGU_ASOS,
      source: {
        obs: 'Meteostat (기상청 대구 ASOS 143 SYNOP, NOAA ISD 경유) https://meteostat.net — CC BY-NC 4.0',
        fcst: '기상청 LDPS·GDPS 수치예보, Open-Meteo Previous Runs API https://open-meteo.com — CC BY 4.0',
      },
      from,
      to,
      hours,
    }),
  );
  const withObs = hours.filter((h) => h.obs?.ws != null).length;
  const withLdps = hours.filter((h) => h.fcst.kma_ldps?.d1).length;
  console.log(`저장: ${file} (${hours.length}시간, 관측 ${withObs}, LDPS 하루 전 예보 ${withLdps})`);
}

void main();
