'use client';

/**
 * "집에서 주문"에서 고른 동: 도크를 단 집의 받침대(주황)를 모두 보여 주고, 고른 집은 그 층 높이에 고리로 표시한다.
 */
import { useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { defaultConfig } from '@/sim/config';
import { defaultMap } from '@/sim/map/defaultMap';
import { balconyZ, facade } from '@/sim/orders/balcony';
import { findHousehold, hasDock, householdsOf } from '@/sim/orders/households';
import { useSimStore } from '@/store/simStore';
import { useViewStore } from '@/store/viewStore';

export function HouseMarkers() {
  const picked = useViewStore((s) => s.pickedHousehold);
  const share = useSimStore((s) => s.balcony.share);
  const h = picked ? findHousehold(defaultMap, defaultConfig, picked) : undefined;
  const docks = useMemo(() => (h ? householdsOf(defaultMap, defaultConfig, h.buildingId).filter((x) => hasDock(x, share)) : []), [h, share]);
  const ring = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    if (ring.current) ring.current.scale.setScalar(1 + 0.25 * Math.sin(clock.elapsedTime * 4));
  });
  const inst = useRef<THREE.InstancedMesh>(null);
  // 받침대 위치 (같은 모양을 한 번에 그린다)
  useLayoutEffect(() => {
    const m = inst.current;
    if (!m) return;
    const o = new THREE.Object3D();
    docks.forEach((x, i) => {
      const p = x.dock!.point;
      o.position.set(p.x, p.z, -p.y);
      o.rotation.set(0, Math.atan2(x.dock!.approach.x - p.x, -(x.dock!.approach.y - p.y)), 0);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    });
    m.count = docks.length;
    m.instanceMatrix.needsUpdate = true;
  }, [docks]);
  if (!h) return null;
  const b = defaultMap.buildings.find((x) => x.id === h.buildingId)!;
  // 고른 집 위치: 도크가 있으면 받침대, 없으면 그 층 높이의 가장 긴 벽 가운데 바로 바깥
  let at: THREE.Vector3;
  if (h.dock) at = new THREE.Vector3(h.dock.point.x, h.dock.point.z, -h.dock.point.y);
  else {
    let best = facade(b, 0);
    for (let i = 1; i < b.footprint.length; i++) if (facade(b, i).len > best.len) best = facade(b, i);
    const x = best.ax + best.ux * (best.len / 2) + best.nx * 2;
    const y = best.ay + best.uy * (best.len / 2) + best.ny * 2;
    at = new THREE.Vector3(x, balconyZ(defaultConfig, h.floor), -y);
  }
  return (
    <group>
      <instancedMesh key={docks.length} ref={inst} args={[undefined, undefined, Math.max(1, docks.length)]}>
        <boxGeometry args={[1.6, 1, 1.2]} />
        <meshStandardMaterial color="#d97706" emissive="#d97706" emissiveIntensity={0.25} />
      </instancedMesh>
      <mesh ref={ring} position={at} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[3, 4, 32]} />
        <meshBasicMaterial color={hasDock(h, share) ? '#f59e0b' : '#a855f7'} side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}
