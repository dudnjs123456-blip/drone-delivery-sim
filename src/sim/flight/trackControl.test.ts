/** M16 빌딩풍 속 경로 복원: 복원 가속도 + 앞보기 축소 */
import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../config';
import type { Vec3 } from '../types';
import { type KinematicState, type MotionLimits, limitsFromConfig, stepAlongPath } from './kinematics';

const DT = defaultConfig.time.fixedDtSec;
const lim = limitsFromConfig(defaultConfig);
const old: MotionLimits = { ...lim, trackAccel: null, trackShrinkLookahead: false };

/** 동쪽으로 곧게 나는 중 옆바람(북쪽으로)이 갑자기 불고 돌풍이 커졌다 줄었다 할 때 선에서 가장 멀어진 거리 */
function maxOffset(l: MotionLimits): { max: number; maxAcc: number; endOff: number; off5: number } {
  const path: Vec3[] = [
    { x: 0, y: 0, z: 30 },
    { x: 800, y: 0, z: 30 },
  ];
  const s: KinematicState = { position: { x: 0, y: 0, z: 30 }, velocity: { x: 11, y: 0, z: 0 } };
  let wp = 1;
  let max = 0;
  let off5 = 0;
  let maxAcc = 0;
  let prevAir: Vec3 | null = null;
  for (let t = 0; t < 40; t += DT) {
    const gust = t < 5 ? 0 : 7 + 3 * Math.sin(((t - 5) / 6) * Math.PI * 2);
    const r = stepAlongPath(s, path, wp, l, DT, { x: 0.001, y: gust, z: 0 });
    wp = r.wpIndex;
    max = Math.max(max, Math.abs(s.position.y));
    if (Math.abs(s.position.y) > 5) off5 += DT;
    if (prevAir && s.air) maxAcc = Math.max(maxAcc, Math.hypot(s.air.x - prevAir.x, s.air.y - prevAir.y, s.air.z - prevAir.z) / DT);
    prevAir = s.air ? { ...s.air } : null;
  }
  return { max, maxAcc, endOff: Math.abs(s.position.y), off5 };
}

describe('경로 복원 제어 (M16)', () => {
  it('기본값: 이탈 3m 부터 복원 가속도 4 m/s², 앞보기 축소 켬', () => {
    expect(defaultConfig.drone.trackAccelMs2).toBe(4);
    expect(defaultConfig.drone.trackFromM).toBe(3);
    expect(defaultConfig.drone.trackShrinkLookahead).toBe(true);
    expect(lim.trackAccel).toBe(4);
  });

  it('옆바람·돌풍에 밀려도 예전 제어보다 선에서 덜 벗어나고 빨리 돌아온다', () => {
    const a = maxOffset(old);
    const b = maxOffset(lim);
    expect(a.max).toBeGreaterThan(8);
    expect(b.max).toBeLessThan(a.max * 0.85);
    expect(b.off5).toBeLessThan(a.off5 * 0.7);
    expect(b.endOff).toBeLessThan(3);
  });

  it('복원 가속도 한도를 넘지 않고, 선 가까이에서는 평소 가속도만 쓴다', () => {
    const b = maxOffset(lim);
    expect(b.maxAcc).toBeLessThanOrEqual(4 + 1e-6);
    // 바람 없이 곧은 길: 이탈이 없으므로 평소 가속도 안
    const s: KinematicState = { position: { x: 0, y: 0, z: 30 }, velocity: { x: 0, y: 0, z: 0 } };
    let wp = 1;
    let acc = 0;
    for (let t = 0; t < 30; t += DT) {
      const v0 = { ...s.velocity };
      const r = stepAlongPath(s, [{ x: 0, y: 0, z: 30 }, { x: 300, y: 0, z: 30 }], wp, lim, DT);
      wp = r.wpIndex;
      if (r.done) break;
      acc = Math.max(acc, Math.hypot(s.velocity.x - v0.x, s.velocity.y - v0.y) / DT);
    }
    expect(acc).toBeLessThanOrEqual(lim.maxAccel + 1e-6);
  });
});
