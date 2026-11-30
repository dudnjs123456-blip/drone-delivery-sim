'use client';

import { Edges } from '@react-three/drei';
import { useMemo } from 'react';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Building } from '@/sim/types';
import { EXTRUDE_TO_ENU_ROTATION } from '../coords';
import { palette } from './palette';

/** 이보다 많으면(실제 지도) 건물을 종류별 한 덩어리로 합쳐 그린다: 건물마다 그리면 수백 번 그려야 한다 */
const MERGE_ABOVE = 150;

function extrude(b: Building) {
  const shape = new THREE.Shape(b.footprint.map(([x, y]) => new THREE.Vector2(x, y)));
  return new THREE.ExtrudeGeometry(shape, { depth: b.heightM, bevelEnabled: false });
}

function BuildingMesh({ building }: { building: Building }) {
  const geometry = useMemo(() => extrude(building), [building]);

  const isApt = building.kind === 'APARTMENT';

  return (
    // ExtrudeGeometry 그룹: 0 = 윗면·바닥면, 1 = 옆면
    <mesh geometry={geometry} rotation={EXTRUDE_TO_ENU_ROTATION} castShadow receiveShadow>
      <meshStandardMaterial attach="material-0" color={isApt ? palette.apartmentRoof : palette.commercialRoof} />
      <meshStandardMaterial attach="material-1" color={isApt ? palette.apartmentWall : palette.commercialWall} />
      <Edges threshold={15} color="#5b6470" />
    </mesh>
  );
}

/** 같은 종류 건물을 한 메시로. 윗면·옆면 색은 정점 색으로 (재질 하나). 윤곽선은 옥상 테두리만 */
function MergedBuildings({ buildings, apt }: { buildings: Building[]; apt: boolean }) {
  const { geometry, edges } = useMemo(() => {
    const roof = new THREE.Color(apt ? palette.apartmentRoof : palette.commercialRoof);
    const wall = new THREE.Color(apt ? palette.apartmentWall : palette.commercialWall);
    const parts = buildings.map((b) => {
      const g = extrude(b);
      const n = g.getAttribute('normal');
      const col = new Float32Array(n.count * 3);
      for (let i = 0; i < n.count; i++) {
        // 돌리기 전 좌표계에서 깊이(높이)는 z: 법선이 z 쪽이면 윗면·바닥면
        const c = Math.abs(n.getZ(i)) > 0.5 ? roof : wall;
        col[i * 3] = c.r;
        col[i * 3 + 1] = c.g;
        col[i * 3 + 2] = c.b;
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.clearGroups();
      return g;
    });
    const g = parts.length ? mergeGeometries(parts, false) : null;
    parts.forEach((p) => p.dispose());
    const pts: number[] = [];
    for (const b of buildings) {
      const f = b.footprint;
      for (let i = 0; i < f.length; i++) {
        const [ax, ay] = f[i];
        const [bx, by] = f[(i + 1) % f.length];
        pts.push(ax, ay, b.heightM, bx, by, b.heightM);
      }
    }
    const e = new THREE.BufferGeometry();
    e.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    return { geometry: g, edges: e };
  }, [buildings, apt]);
  if (!geometry) return null;
  return (
    <group rotation={EXTRUDE_TO_ENU_ROTATION}>
      <mesh geometry={geometry} castShadow receiveShadow>
        <meshStandardMaterial vertexColors />
      </mesh>
      <lineSegments geometry={edges}>
        <lineBasicMaterial color="#5b6470" />
      </lineSegments>
    </group>
  );
}

export function Buildings({ buildings }: { buildings: Building[] }) {
  // 부모가 다시 그려져도 합친 메시를 다시 만들지 않게 나눈 목록을 고정한다
  const [apts, others] = useMemo(() => [buildings.filter((b) => b.kind === 'APARTMENT'), buildings.filter((b) => b.kind !== 'APARTMENT')], [buildings]);
  if (buildings.length > MERGE_ABOVE) {
    return (
      <>
        <MergedBuildings buildings={apts} apt />
        <MergedBuildings buildings={others} apt={false} />
      </>
    );
  }
  return (
    <>
      {buildings.map((b) => (
        <BuildingMesh key={b.id} building={b} />
      ))}
    </>
  );
}
