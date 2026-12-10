#!/usr/bin/env node
/**
 * 실제 지도 가져오기: OpenStreetMap(Overpass) → src/data/maps/<id>.json
 *
 *   npm run import-map -- --preset suseong
 *   npm run import-map -- --lat 35.83 --lon 128.62 --half 500 --id mymap --name "우리 동네"
 *   npm run import-map -- --input data-raw/suseong.osm.json --preset suseong   (저장한 원본으로 다시 변환)
 *   npm run import-map -- --list
 *   npm run import-map -- --use virtual        (가상 단지로 되돌리기)
 *   --no-activate : 변환만 하고 활성 지도는 그대로
 *   --no-fill     : 빈 블록 도심·산업 건물 자동 배치를 끈다
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ATTRIBUTION, DAEGU_PRESETS, PRESETS, osmToMap, overpassQuery } from './lib/osmToMap.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MAPS_DIR = join(ROOT, 'src', 'data', 'maps');
const RAW_DIR = join(ROOT, 'data-raw');
const INDEX = join(MAPS_DIR, 'index.ts');
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) continue;
    const key = k.slice(2);
    if (['list', 'no-activate', 'no-fill'].includes(key)) a[key] = true;
    else a[key] = argv[++i];
  }
  return a;
}

function mapIds() {
  if (!existsSync(MAPS_DIR)) return [];
  return readdirSync(MAPS_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -5))
    .sort();
}

function currentActive() {
  if (!existsSync(INDEX)) return 'virtual';
  const m = readFileSync(INDEX, 'utf8').match(/ACTIVE_MAP_ID: string = '([^']+)'/);
  return m ? m[1] : 'virtual';
}

/** src/data/maps/index.ts 를 다시 쓴다 (JSON 파일을 모두 등록) */
function writeIndex(active) {
  const ids = mapIds();
  const ident = (id) => `m_${id.replace(/[^A-Za-z0-9_]/g, '_')}`;
  const lines = [
    '// 자동 생성 파일: npm run import-map 이 다시 쓴다. 직접 고치지 마세요.',
    ...ids.map((id) => `import ${ident(id)} from './${id}.json';`),
    '',
    '/** 가져온 실제 지도 (id → map.json 형식 원본). 가상 단지는 id "virtual" (src/data/map.json) */',
    `export const MAPS: Record<string, unknown> = {${ids.length ? '\n' + ids.map((id) => `  '${id}': ${ident(id)},`).join('\n') + '\n' : ''}};`,
    '',
    '/** 기본으로 쓸 지도 (환경 변수 NEXT_PUBLIC_MAP 이 있으면 그쪽이 먼저) */',
    `export const ACTIVE_MAP_ID: string = '${active}';`,
    '',
  ];
  writeFileSync(INDEX, lines.join('\n'));
}

async function fetchOverpass(query) {
  let last;
  for (const url of SERVERS) {
    try {
      console.log(`Overpass 요청: ${url}`);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'drone-delivery-sim-map-import/1.0' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(180_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
      return await res.json();
    } catch (e) {
      last = e;
      console.warn(`  실패: ${e.message}`);
    }
  }
  throw new Error(`Overpass 서버 ${SERVERS.length}곳 모두 실패: ${last?.message}`);
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  mkdirSync(MAPS_DIR, { recursive: true });

  if (a.list) {
    const active = currentActive();
    console.log('지도 목록 (* 활성):');
    for (const id of ['virtual', ...mapIds()]) console.log(`${id === active ? '*' : ' '} ${id}${id === 'virtual' ? ' (가상 단지)' : ''}`);
    return;
  }
  if (a.use) {
    if (a.use !== 'virtual' && !mapIds().includes(a.use)) throw new Error(`없는 지도: ${a.use} (--list 로 확인)`);
    writeIndex(a.use);
    console.log(`활성 지도: ${a.use}`);
    return;
  }

  const preset = a.preset ? PRESETS[a.preset] : null;
  if (a.preset && !preset) throw new Error(`없는 프리셋: ${a.preset} (${Object.keys(PRESETS).join(', ')})`);
  const lat = a.lat !== undefined ? Number(a.lat) : preset?.lat;
  const lon = a.lon !== undefined ? Number(a.lon) : preset?.lon;
  const half = a.half !== undefined ? Number(a.half) : (preset?.half ?? 400);
  const id = a.id ?? a.preset ?? 'custom';
  const name = a.name ?? preset?.name ?? `OSM ${lat}, ${lon}`;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('--preset 또는 --lat/--lon 이 필요합니다');
  if (!/^[a-z0-9-]+$/.test(id) || id === 'virtual' || id === 'index') throw new Error(`쓸 수 없는 id: ${id} (영소문자·숫자·- 만)`);

  let osm;
  if (a.input) {
    osm = JSON.parse(readFileSync(a.input, 'utf8'));
    console.log(`원본 파일: ${a.input}`);
  } else {
    osm = await fetchOverpass(overpassQuery(lat, lon, half));
    mkdirSync(RAW_DIR, { recursive: true });
    const raw = join(RAW_DIR, `${id}.osm.json`);
    writeFileSync(raw, JSON.stringify(osm));
    console.log(`원본 저장: ${raw} (요소 ${osm.elements?.length ?? 0}개)`);
  }

  const { map, report } = osmToMap(osm, { lat, lon, halfSizeM: half, name, fill: !a['no-fill'] });
  writeFileSync(join(MAPS_DIR, `${id}.json`), JSON.stringify(map, null, 1) + '\n');
  const active = a['no-activate'] ? currentActive() : id;
  writeIndex(active);

  const pct = (n) => `${((n / Math.max(1, report.buildings)) * 100).toFixed(0)}%`;
  console.log(`\n지도 ${id}: ${name} (중심 ${lat}, ${lon}, ±${half}m)`);
  console.log(`건물 ${report.buildings}동 (아파트 ${report.apartments}, 그 밖 ${report.commercial}) · 높이 추정 ${report.heightEstimated}동 (${pct(report.heightEstimated)})`);
  console.log(`  제외: 지하 ${report.skipped.underground}, 20m² 미만 ${report.skipped.small}, 범위 밖 ${report.skipped.outside}, 열린 선 ${report.skipped.open}`);
  console.log(`음식점 ${report.food}곳 · 도크 후보 ${report.dockCandidates}곳 · 비행금지구역 ${report.noFlyZones}곳`);
  console.log(`화면 장식: 도로 ${report.roads}개 · 물·공원·주차장 ${report.areas}곳 · 나무 ${report.trees}그루`);
  for (const d of report.docks) console.log(`  ${d.id}: ${d.buildingId}${d.name ? ` (${d.name})` : ''} 옥상 ${d.z}m, (${d.x}, ${d.y}), 패드 ${d.pads}`);
  for (const s of report.stores) console.log(`  ${s.id}: ${s.name}, 도크까지 ${s.walkToDockSec}s${s.thru ? `, 드론 스루 ${s.thru}` : ', 드론 스루 없음'}`);
  for (const s of report.stations) console.log(`  ${s.id}: (${s.x}, ${s.y}), 담당 아파트 ${s.serves}동`);
  for (const w of report.warnings) console.warn(`주의: ${w}`);
  if (DAEGU_PRESETS.has(a.preset ?? '')) console.warn('경고: 대구공항(K2) 관제권은 지도에 없습니다. 실제로는 비행 승인이 필요한 구역입니다.');
  console.log(`\n저장: src/data/maps/${id}.json · 활성 지도: ${active}`);
  console.log(ATTRIBUTION);
}

main().catch((e) => {
  console.error(`실패: ${e.message}`);
  process.exit(1);
});
