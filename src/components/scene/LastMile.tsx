'use client';

/**
 * 라스트 마일 3D: 스테이션 옆 대기 화물 더미와, 동 출입구까지 걸어가는 단지 배송원.
 * 위치는 useFrame 에서 엔진 스냅샷을 직접 읽어 갱신한다 (리렌더 없음).
 */
import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { defaultMap } from '@/sim/map/defaultMap';
import { engine, useSimStore } from '@/store/simStore';
import { setLabelAnchor } from '../labels/labels';
import { courierDisplayPos, stationPilePos } from '../scenePos';

const PERSON_SCALE = 4;
const PILE_MAX = 12;

function Courier({ id, slot }: { id: string; slot: number }) {
  const g = useRef<THREE.Group>(null);
  const body = useRef<THREE.Group>(null);
  const boxes = useRef<THREE.Group>(null);
  const last = useRef(new THREE.Vector3());
  useFrame(({ clock }) => {
    const c = engine.getSnapshot().couriers.find((x) => x.id === id);
    if (!c || !g.current) return;
    const { pos: p, moving, visible } = courierDisplayPos(c, slot);
    g.current.visible = visible;
    g.current.position.set(p.x, p.z, -p.y);
    if (body.current) body.current.position.y = moving ? Math.abs(Math.sin(clock.elapsedTime * 9)) * 0.12 : 0;
    const dx = p.x - last.current.x;
    const dz = -p.y - last.current.z;
    if (Math.hypot(dx, dz) > 0.01) g.current.rotation.y = Math.atan2(dx, dz);
    last.current.set(p.x, p.z, -p.y);
    if (boxes.current) {
      boxes.current.children.forEach((b, i) => {
        b.visible = i < c.orderIds.length;
      });
    }
    setLabelAnchor(`courier:${id}`, p.x, (visible ? p.z : 0) + 11, -p.y);
  });
  return (
    <group ref={g} scale={PERSON_SCALE}>
      <group ref={body}>
        <mesh position={[0, 0.55, 0]} castShadow>
          <capsuleGeometry args={[0.22, 0.6, 4, 10]} />
          {/* 단지 배송원: 초록 조끼 */}
          <meshStandardMaterial color="#15803d" />
        </mesh>
        <mesh position={[0, 1.2, 0]}>
          <sphereGeometry args={[0.17, 12, 12]} />
          <meshStandardMaterial color="#fcd34d" />
        </mesh>
        <group ref={boxes} position={[0, 0.7, 0.3]}>
          {[0, 1, 2].map((i) => (
            <mesh key={i} position={[0, i * 0.22, 0]} visible={false}>
              <boxGeometry args={[0.35, 0.2, 0.3]} />
              <meshStandardMaterial color="#a16207" />
            </mesh>
          ))}
        </group>
      </group>
    </group>
  );
}

/** 스테이션 옆, 배송원을 기다리는 화물 (대기 수만큼, 최대 12개) */
function Pile({ stationId }: { stationId: string }) {
  const g = useRef<THREE.Group>(null);
  const p = stationPilePos(stationId);
  useFrame(() => {
    const q = engine.getSnapshot().stationQueues.find((x) => x.stationId === stationId);
    const n = q?.queue.length ?? 0;
    g.current?.children.forEach((b, i) => {
      b.visible = i < n;
    });
  });
  return (
    <group ref={g} position={[p.x, 0, -p.y]}>
      {Array.from({ length: PILE_MAX }, (_, i) => (
        <mesh key={i} position={[(i % 3) * 1.4 - 1.4, 0.5 + Math.floor(i / 3) * 1.0, (Math.floor(i / 6) % 2) * 1.2]} visible={false} castShadow>
          <boxGeometry args={[1.2, 0.9, 1.1]} />
          <meshStandardMaterial color="#a16207" />
        </mesh>
      ))}
    </group>
  );
}

export function LastMileActivity() {
  // 배송원 목록은 지도에서 정해지므로 id 만 구독한다
  const ids = useSimStore((s) => s.couriers.map((c) => `${c.id}|${c.stationId}`).join(','));
  const list = ids ? ids.split(',').map((x) => x.split('|')) : [];
  return (
    <group>
      {defaultMap.stations.map((s) => (
        <Pile key={s.id} stationId={s.id} />
      ))}
      {list.map(([id, stationId]) => (
        <Courier key={id} id={id} slot={list.filter(([, st]) => st === stationId).findIndex(([x]) => x === id)} />
      ))}
    </group>
  );
}
