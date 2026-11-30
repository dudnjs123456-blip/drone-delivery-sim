'use client';

/**
 * 하늘·해·달·별·안개를 시각과 날씨로 정한다.
 * - 시각: 화면 시계(시작 시각 + 시뮬레이션 시간) → 해 고도·방위 → 빛 색·세기, 그림자 방향, 하늘색
 * - 날씨: 비·낮은 시정 → 흐린 하늘(회색), 약한 그림자, 짙은 안개
 * 다른 장면 요소(창문 불빛·가로등·드론 위치등)는 envState 를 매 프레임 읽어 밤 정도를 맞춘다.
 */
import { Sky, Stars } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { defaultMap } from '@/sim/map/defaultMap';
import { engine, useSimStore } from '@/store/simStore';
import { useViewStore } from '@/store/viewStore';
import { hourAt, sunAt } from './sun';

/** 매 프레임 갱신: 0 = 한낮, 1 = 한밤 / 흐림 0~1 */
export const envState = { night: 0, cloud: 0, hour: 13, sunElevation: 0.5 };

const c = (h: string) => new THREE.Color(h);
const DAY_SKY = c('#9cc7ea');
const DUSK = c('#f0a46a');
const NIGHT = c('#0b1630');
const OVERCAST = c('#a9b3bd');
const OVERCAST_NIGHT = c('#1c232c');
const SUN_DAY = c('#fff6e5');
const SUN_LOW = c('#ffb070');

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

export function SceneEnvironment() {
  const quality = useViewStore((s) => s.quality);
  const rain = useSimStore((s) => s.weather.state.rainMmH);
  const vis = useSimStore((s) => s.weather.state.visibilityM);
  const sun = useRef<THREE.DirectionalLight>(null);
  const moon = useRef<THREE.DirectionalLight>(null);
  const hemi = useRef<THREE.HemisphereLight>(null);
  const [skyHour, setSkyHour] = useState(13);

  const { cx, cy, span } = useMemo(() => {
    const { minX, minY, maxX, maxY } = defaultMap.bounds;
    return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, span: Math.max(maxX - minX, maxY - minY) };
  }, []);
  const target = useMemo(() => {
    const o = new THREE.Object3D();
    o.position.set(cx, 0, -cy);
    return o;
  }, [cx, cy]);

  // 흐림: 비가 오거나 시정이 낮으면
  const cloud = Math.max(clamp01(rain / 4), clamp01((4000 - vis) / 3000) * 0.8);
  const fogFar = Math.min(6000, Math.max(250, vis * 1.2));
  useFrame(({ scene }) => {
    const { startHour, flowing } = useViewStore.getState().clock;
    const hour = hourAt(startHour, flowing, engine.getSnapshot().time);
    const s = sunAt(hour);
    const el = s.elevation;
    // 밤 정도: 해가 지평선 아래 -2° → 0, -10° → 1
    const night = smooth(-0.03, -0.17, el);
    const lowSun = 1 - smooth(0.05, 0.35, el);
    envState.night = night;
    envState.cloud = cloud;
    envState.hour = hour;
    envState.sunElevation = el;
    if (Math.abs(hour - skyHour) > 0.03) setSkyHour(hour);

    // 배경·안개 색: 낮 하늘 → 노을 → 밤, 흐리면 회색
    const sky = DAY_SKY.clone().lerp(DUSK, lowSun * (1 - night) * 0.8).lerp(NIGHT, night);
    const over = sky.lerp(night > 0.5 ? OVERCAST_NIGHT : OVERCAST, cloud).lerp(OVERCAST_NIGHT, night * cloud);
    if (!(scene.background instanceof THREE.Color)) scene.background = new THREE.Color();
    (scene.background as THREE.Color).copy(over);
    if (!(scene.fog instanceof THREE.Fog)) scene.fog = new THREE.Fog(over, fogFar * 0.25, fogFar);
    const fog = scene.fog as THREE.Fog;
    fog.color.copy(over);
    fog.near = fogFar * (cloud > 0.3 ? 0.1 : 0.35);
    fog.far = fogFar;

    // 해: 방향·색·세기 (구름이 많으면 약하고 그림자도 흐리게)
    const L = sun.current;
    if (L) {
      const d = Math.max(400, span);
      L.position.set(cx + s.dir.x * d, Math.max(5, s.dir.z * d), -(cy + s.dir.y * d));
      L.color.copy(SUN_DAY).lerp(SUN_LOW, lowSun);
      L.intensity = Math.max(0, Math.sin(el)) * 3.2 * (1 - 0.75 * cloud) + (el > 0 ? 0.15 : 0);
      L.castShadow = el > 0.03 && cloud < 0.85 && quality !== 'low';
    }
    // 달: 밤에 푸른 약한 빛 (해 반대편)
    if (moon.current) {
      moon.current.position.set(cx - s.dir.x * 600, 500, -(cy - s.dir.y * 600));
      moon.current.intensity = night * 0.7 * (1 - 0.5 * cloud);
    }
    if (hemi.current) {
      // 밤에도 도시 불빛으로 완전히 깜깜하지는 않다
      hemi.current.intensity = 0.55 + (1 - night) * 0.5 * (1 - 0.3 * cloud);
      hemi.current.color.copy(over).lerp(c('#ffffff'), 0.5 * (1 - night));
      hemi.current.groundColor.set(night > 0.5 ? '#3a4a3a' : '#6f7d62');
    }
  });

  const s = sunAt(skyHour);
  const sunPos = new THREE.Vector3(s.dir.x, s.dir.z, -s.dir.y).multiplyScalar(1000);
  const showSky = cloud < 0.6 && s.elevation > -0.12;
  const shadowSize = quality === 'high' ? 4096 : 2048;
  const half = Math.max(450, span * 0.6);

  return (
    <>
      {showSky && <Sky distance={4500} sunPosition={sunPos} turbidity={2 + cloud * 10} rayleigh={0.6 + (1 - Math.max(0, Math.sin(s.elevation))) * 1.8} mieCoefficient={0.005} mieDirectionalG={0.8} />}
      {s.elevation < -0.05 && cloud < 0.5 && <Stars radius={3000} depth={200} count={quality === 'low' ? 1500 : 4000} factor={60} fade />}
      <hemisphereLight ref={hemi} args={['#ffffff', '#6f7d62', 0.9]} />
      <primitive object={target} />
      <directionalLight
        ref={sun}
        target={target}
        castShadow
        shadow-mapSize={[shadowSize, shadowSize]}
        shadow-camera-left={-half}
        shadow-camera-right={half}
        shadow-camera-top={half}
        shadow-camera-bottom={-half}
        shadow-camera-near={10}
        shadow-camera-far={Math.max(1500, span * 2.5)}
        shadow-bias={-0.0004}
        shadow-normalBias={0.6}
      />
      <directionalLight ref={moon} color="#9fb4ff" intensity={0} target={target} />
    </>
  );
}
