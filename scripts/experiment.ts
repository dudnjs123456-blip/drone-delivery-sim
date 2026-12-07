/**
 * 다중 시드 실험 CLI.
 *
 *   npm run experiment -- --list
 *   npm run experiment -- fleet-modes --seeds 10
 *   npm run experiment -- wind --seeds 5 --map virtual --workers 3
 *
 * 결과: 터미널 표 + out/experiments/<실험>-<지도>-s<시드수>-<시각>.{runs.csv,summary.csv,md}
 * CPU 코어마다 worker 를 하나씩 띄워 (조건, 시드) 실행을 나눠 돈다. 같은 시드면 결과가 항상 같다.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import rawVirtual from '../src/data/map.json';
import { MAPS } from '../src/data/maps';
import { defaultConfig } from '../src/sim/config';
import { EXPERIMENTS, experimentById } from '../src/sim/experiments/presets';
import {
  type RunMetrics,
  METRICS,
  diffsVsBaseline,
  fmtSummary,
  plannedRuns,
  runOnce,
  runsToCsv,
  seedList,
  summarizeRuns,
  summaryToCsv,
  summaryToMarkdown,
} from '../src/sim/experiments/runExperiment';
import { MAP_ID, prepareMap } from '../src/sim/map/defaultMap';

interface Job {
  idx: number;
  condId: string;
  seed: number;
}

function loadMapById(id: string) {
  if (id === 'virtual') return prepareMap(rawVirtual);
  const raw = MAPS[id];
  if (!raw) throw new Error(`없는 지도: ${id} (있는 지도: virtual, ${Object.keys(MAPS).join(', ')})`);
  return prepareMap(raw);
}

// ── worker ──
if (!isMainThread) {
  const { specId, mapId } = workerData as { specId: string; mapId: string };
  const spec = experimentById(specId)!;
  const map = loadMapById(mapId);
  parentPort!.on('message', (job: Job | null) => {
    if (!job) return process.exit(0);
    const cond = spec.conditions.find((c) => c.id === job.condId)!;
    parentPort!.postMessage({ idx: job.idx, r: runOnce(map, defaultConfig, cond, job.seed) });
  });
} else {
  void main();
}

/** 터미널 표시 폭 (한글·전각 문자는 2칸) */
const width = (s: string) => [...s].reduce((w, ch) => w + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿＀-｠]/.test(ch) ? 2 : 1), 0);
const pad = (s: string, w: number) => s + ' '.repeat(Math.max(1, w - width(s)));

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const positional = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && !all[i - 1]?.startsWith('--'));
  if (process.argv.includes('--list') || !positional[0]) {
    console.log('실험 목록 (npm run experiment -- <id> --seeds N [--map virtual|suseong|virtual-city] [--workers N] [--base 1])\n');
    for (const e of EXPERIMENTS) console.log(`  ${e.id.padEnd(12)} ${e.title} — ${e.question}`);
    return;
  }
  const spec = experimentById(positional[0]);
  if (!spec) throw new Error(`없는 실험: ${positional[0]} (--list 로 확인)`);
  const seeds = seedList(Number(arg('seeds') ?? 5), Number(arg('base') ?? 1));
  const mapId = arg('map') ?? MAP_ID;
  loadMapById(mapId); // 지도 이름을 먼저 확인
  const plan = plannedRuns(spec, seeds);
  const nWorkers = Math.max(1, Math.min(plan.length, Number(arg('workers') ?? Math.max(1, availableParallelism() - 1))));

  console.log(`${spec.title} — 지도 ${mapId}, 조건 ${spec.conditions.length}개 × 시드 ${seeds.length}개 = ${plan.length}회, worker ${nWorkers}개`);
  const t0 = Date.now();
  const results: RunMetrics[] = new Array(plan.length);
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: nWorkers }, () => {
      return new Promise<void>((resolve, reject) => {
        const w = new Worker(new URL(import.meta.url), { workerData: { specId: spec.id, mapId }, execArgv: ['--import', 'tsx'] });
        const feed = () => {
          if (next >= plan.length) return w.postMessage(null);
          const idx = next++;
          w.postMessage({ idx, condId: plan[idx].cond.id, seed: plan[idx].seed } satisfies Job);
        };
        w.on('message', ({ idx, r }: { idx: number; r: RunMetrics }) => {
          results[idx] = r;
          done++;
          const sec = (Date.now() - t0) / 1000;
          const eta = (sec / done) * (plan.length - done);
          process.stdout.write(`\r  ${done}/${plan.length}  ${sec.toFixed(0)}s 경과, 약 ${eta.toFixed(0)}s 남음   `);
          feed();
        });
        w.on('error', reject);
        w.on('exit', () => resolve());
        feed();
      });
    }),
  );
  process.stdout.write('\n\n');

  const summaries = summarizeRuns(spec, results);
  const diffs = diffsVsBaseline(spec, results);
  const metrics = METRICS.filter((m) => summaries.some((s) => s.metrics[m.key]));
  const w0 = Math.max(...metrics.map((m) => width(`${m.label}(${m.unit})`))) + 2;
  const colW = Math.max(18, ...summaries.map((s) => width(s.label) + 2));
  console.log(pad('', w0) + summaries.map((s) => pad(s.label, colW)).join(''));
  for (const m of metrics) {
    const cells = summaries.map((s, i) => {
      const d = diffs[i][m.key];
      return pad(fmtSummary(s.metrics[m.key], m.digits) + (d?.significant ? ' *' : ''), colW);
    });
    console.log(pad(`${m.label}(${m.unit})`, w0) + cells.join(''));
  }
  console.log(`\n평균 ± 95% 신뢰구간 (t 분포). * = 첫 열(기준)과 같은 시드끼리 비교해 95% 수준에서 차이 있음. 총 ${((Date.now() - t0) / 1000).toFixed(0)}s`);

  const dir = join(process.cwd(), 'out', 'experiments');
  mkdirSync(dir, { recursive: true });
  const now = new Date();
  const p2 = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}-${p2(now.getHours())}${p2(now.getMinutes())}`;
  const base = join(dir, `${spec.id}-${mapId}-s${seeds.length}-${stamp}`);
  writeFileSync(`${base}.runs.csv`, runsToCsv(spec, results));
  writeFileSync(`${base}.summary.csv`, summaryToCsv(summaries));
  writeFileSync(`${base}.md`, summaryToMarkdown(spec, results) + `\n\n지도 ${mapId}, 시드 ${seeds[0]}~${seeds[seeds.length - 1]}\n`);
  console.log(`저장: ${base}.{runs.csv,summary.csv,md}`);
}
