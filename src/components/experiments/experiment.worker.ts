/// <reference lib="webworker" />
/**
 * 다중 시드 실험 worker: (조건, 시드) 하나를 받아 끝까지 돌리고 결과를 돌려준다.
 * 화면과 같은 지도(defaultMap)·설정을 쓴다.
 */
import { defaultConfig } from '@/sim/config';
import { experimentById } from '@/sim/experiments/presets';
import { runOnce } from '@/sim/experiments/runExperiment';
import { defaultMap } from '@/sim/map/defaultMap';

export interface WorkerJob {
  idx: number;
  specId: string;
  condId: string;
  seed: number;
}

self.onmessage = (e: MessageEvent<WorkerJob>) => {
  const { idx, specId, condId, seed } = e.data;
  try {
    const cond = experimentById(specId)?.conditions.find((c) => c.id === condId);
    if (!cond) throw new Error(`없는 조건: ${specId}/${condId}`);
    self.postMessage({ idx, r: runOnce(defaultMap, defaultConfig, cond, seed, (progress) => self.postMessage({ idx, progress })) });
  } catch (err) {
    self.postMessage({ idx, error: err instanceof Error ? err.message : String(err) });
  }
};
