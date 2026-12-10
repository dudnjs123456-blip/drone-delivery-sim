/**
 * 원자료(data-raw/weather/*.json)에서 시뮬레이터가 쓰는 작은 시간별 표를 만든다.
 *   npm run weather:build
 * 출력: src/data/weather/daegu.json (열 단위 배열, 빈 시간은 null)
 *  - 관측: 풍속·풍향·기온·강수 (ASOS)
 *  - 예보: LDPS 하루 전 발표 풍속·풍향·돌풍·강수·시정 + 분위수 보정표
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WeatherHour } from './fetch-weather';
import { fitQuantileMap } from '../../src/sim/weather/verify';

const dir = join(process.cwd(), 'data-raw', 'weather');
const file = join(dir, readdirSync(dir).filter((f) => f.startsWith('daegu-') && f.endsWith('.json')).sort().pop()!);
const raw = JSON.parse(readFileSync(file, 'utf8')) as { station: unknown; source: Record<string, string>; hours: WeatherHour[] };
const SPLIT = '2025-07-01';

const byT = new Map(raw.hours.map((h) => [h.t, h]));
const t0 = raw.hours[0].t;
const t1 = raw.hours[raw.hours.length - 1].t;
// KST 문자열을 그대로 UTC 인 척 다뤄 1시간씩 걷는다 (서머타임 없음)
const ms = (t: string) => Date.parse(`${t}:00Z`);
const n = (ms(t1) - ms(t0)) / 3_600_000 + 1;
const r1 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const r0 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? null : Math.round(x));

const cols = { ws: [], wd: [], temp: [], prcp: [], fws: [], fwd: [], fgust: [], fprcp: [], fvisKm: [] } as Record<string, (number | null)[]>;
let missing = 0;
for (let i = 0; i < n; i++) {
  const t = new Date(ms(t0) + i * 3_600_000).toISOString().slice(0, 16);
  const h = byT.get(t);
  if (!h?.obs) missing++;
  const f = h?.fcst.kma_ldps?.d1;
  cols.ws.push(r1(h?.obs?.ws));
  cols.wd.push(r0(h?.obs?.wd));
  cols.temp.push(r1(h?.obs?.temp));
  cols.prcp.push(r1(h?.obs?.prcp));
  cols.fws.push(r1(f?.ws));
  cols.fwd.push(r0(f?.wd));
  cols.fgust.push(r1(f?.gust));
  cols.fprcp.push(r1(f?.prcp));
  cols.fvisKm.push(r1(f?.vis == null ? null : f.vis / 1000));
}

const train = raw.hours.filter((h) => h.t < SPLIT && h.obs?.ws != null && h.fcst.kma_ldps?.d1?.ws != null);
const qmap = fitQuantileMap(
  train.map((h) => h.fcst.kma_ldps!.d1!.ws!),
  train.map((h) => h.obs!.ws!),
).map(([a, b]) => [Math.round(a * 100) / 100, Math.round(b * 100) / 100]);

const out = {
  station: raw.station,
  start: t0,
  hours: n,
  source: raw.source,
  forecast: 'kma_ldps 하루 전 발표 (previous_day1)',
  qmapLdpsD1: qmap,
  ...cols,
};
const dest = join(process.cwd(), 'src', 'data', 'weather', 'daegu.json');
writeFileSync(dest, JSON.stringify(out));
console.log(`${dest}: ${n}시간 (${t0} ~ ${t1}), 관측 빈 시간 ${missing}, ${(JSON.stringify(out).length / 1024).toFixed(0)}KB`);
