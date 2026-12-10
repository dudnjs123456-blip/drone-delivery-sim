import { defaultConfig } from '../config';

/**
 * 엔진 돌풍 과정(OU + 돌풍 이벤트)을 그대로 흉내 내, 돌풍 세기 g 에서
 * "1시간 최대 순간풍 / 평균풍" (= 돌풍 계수)이 평균 얼마인지 잰다.
 * 기상 자료의 돌풍 계수를 엔진의 돌풍 세기로 옮길 때 쓴다.
 */
export function simGustFactor(g: number, hours = 30, tau = defaultConfig.wind.gustTauSec): number {
  const dt = 0.5;
  let seed = 12345;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  let ou = 0;
  let ev = 0;
  let sum = 0;
  for (let h = 0; h < hours; h++) {
    let max = 1;
    for (let t = 0; t < 3600; t += dt) {
      ou += (-ou / tau) * dt + 0.35 * g * Math.sqrt((2 * dt) / tau) * gauss();
      if (rnd() < ((g * 1.5) / 60) * dt) ev = Math.max(ev, (0.5 + 0.7 * rnd()) * g);
      ev *= Math.exp(-dt / 3);
      max = Math.max(max, 1 + Math.max(0, ou + ev));
    }
    sum += max;
  }
  return sum / hours;
}

/** simGustFactor(g) 표, g = 0, 0.1, …, 1 (gust.test.ts 가 엔진 설정과 맞는지 확인한다) */
export const GUST_FACTOR_TABLE: readonly number[] = [1, 1.15, 1.31, 1.48, 1.64, 1.81, 1.99, 2.18, 2.36, 2.55, 2.76];

/** 돌풍 계수 → 엔진 돌풍 세기 (표를 거꾸로 선형 보간, 0~1 로 자른다) */
export function gustinessFromFactor(factor: number): number {
  const t = GUST_FACTOR_TABLE;
  if (!(factor > t[0])) return 0;
  for (let i = 1; i < t.length; i++) {
    if (factor <= t[i]) return (i - 1 + (factor - t[i - 1]) / (t[i] - t[i - 1])) / 10;
  }
  return 1;
}
