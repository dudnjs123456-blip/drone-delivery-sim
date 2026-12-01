'use client';

/**
 * 건물: 종류(아파트·그 밖)별로 옆면과 옥상을 각각 한 메시로 합쳐 그린다 (건물이 수백 동이어도 몇 번만 그린다).
 * - 옆면: 층(3m)에 맞춘 창·발코니 텍스처, 동마다 다른 색조(정점 색), 밤에는 창 불빛(emissive)
 * - 옥상: 콘크리트 텍스처
 */
import { useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Building } from '@/sim/types';
import { EXTRUDE_TO_ENU_ROTATION } from '../coords';
import { envState } from './SceneEnvironment';
import { APT_TILE, COM_TILE, IND_TILE, textures } from './textures';

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}

/** ExtrudeGeometry 를 그룹(0 = 윗면·바닥면, 1 = 옆면)별 geometry 로 나눈다 */
function splitGroups(g: THREE.BufferGeometry): [THREE.BufferGeometry, THREE.BufferGeometry] {
  const src = g.index ? g.toNonIndexed() : g;
  const out = [0, 1].map((gi) => {
    const grp = src.groups.filter((x) => (x.materialIndex ?? 0) === gi);
    const part = new THREE.BufferGeometry();
    for (const name of ['position', 'normal', 'uv'] as const) {
      const a = src.getAttribute(name) as THREE.BufferAttribute;
      const n = a.itemSize;
      const arr: number[] = [];
      for (const r of grp) for (let i = r.start; i < r.start + r.count; i++) for (let k = 0; k < n; k++) arr.push(a.array[i * n + k]);
      part.setAttribute(name, new THREE.Float32BufferAttribute(arr, n));
    }
    return part;
  });
  return [out[0], out[1]];
}

/** 동마다 다른 색조 (아파트는 미색~회백, 상가는 베이지·회색·벽돌빛) */
function tint(b: Building): THREE.Color {
  const r = hash(b.id);
  if (b.kind === 'APARTMENT') return new THREE.Color().setHSL(0.09 + r * 0.06, 0.08 + r * 0.1, 0.9 + r * 0.08);
  if (b.kind === 'INDUSTRIAL') return new THREE.Color(['#d4dade', '#c3ccd4', '#d9d4c8', '#b9c7cf', '#cfd8cf'][Math.floor(r * 5)]);
  // 높은 오피스는 유리 느낌으로 푸르게
  if (b.heightM > 45) return new THREE.Color(['#aebfcf', '#b7c4cc', '#9fb3c4', '#c4ccd2'][Math.floor(r * 4)]);
  const palette = ['#e6dccb', '#cfcac3', '#d9b9a0', '#c7ced3', '#e3d6bf', '#b9aea2'];
  return new THREE.Color(palette[Math.floor(r * palette.length)]);
}

function colorize(g: THREE.BufferGeometry, col: THREE.Color) {
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = col.r;
    arr[i * 3 + 1] = col.g;
    arr[i * 3 + 2] = col.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}

type Kind = 'apt' | 'com' | 'ind';

function BuildingGroup({ buildings, kind }: { buildings: Building[]; kind: Kind }) {
  const apt = kind === 'apt';
  const { walls, roofs, edges, wallMat, roofMat } = useMemo(() => {
    const t = textures();
    const wallParts: THREE.BufferGeometry[] = [];
    const roofParts: THREE.BufferGeometry[] = [];
    for (const b of buildings) {
      const shape = new THREE.Shape(b.footprint.map(([x, y]) => new THREE.Vector2(x, y)));
      const g = new THREE.ExtrudeGeometry(shape, { depth: b.heightM, bevelEnabled: false });
      const [cap, side] = splitGroups(g);
      g.dispose();
      const col = tint(b);
      colorize(side, col);
      colorize(cap, new THREE.Color(1, 1, 1).lerp(col, 0.3));
      wallParts.push(side);
      roofParts.push(cap);
    }
    const walls = wallParts.length ? mergeGeometries(wallParts, false) : null;
    const roofs = roofParts.length ? mergeGeometries(roofParts, false) : null;
    [...wallParts, ...roofParts].forEach((p) => p.dispose());
    // 옥상 테두리 (윤곽이 너무 진하지 않게)
    const pts: number[] = [];
    for (const b of buildings) {
      const f = b.footprint;
      for (let i = 0; i < f.length; i++) {
        const [ax, ay] = f[i];
        const [bx, by] = f[(i + 1) % f.length];
        pts.push(ax, ay, b.heightM, bx, by, b.heightM);
      }
    }
    const edges = new THREE.BufferGeometry();
    edges.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    // 옆면 UV = (벽 방향 m, 1 - 높이 m): 높이가 위로 갈수록 텍스처도 위로 가게 v 를 뒤집고 층 경계에 맞춘다
    const tile = kind === 'apt' ? APT_TILE : kind === 'ind' ? IND_TILE : COM_TILE;
    const facade = t[kind];
    const map = facade.map.clone();
    const em = facade.emissive.clone();
    for (const x of [map, em]) {
      x.repeat.set(1 / tile.w, -1 / tile.h);
      x.offset.set(0, 1 / tile.h);
      x.needsUpdate = true;
    }
    const wallMat = new THREE.MeshStandardMaterial({ map, emissiveMap: em, emissive: new THREE.Color('#ffffff'), emissiveIntensity: 0, vertexColors: true, roughness: 0.82, metalness: 0.05 });
    const roofMat = new THREE.MeshStandardMaterial({ map: t.roof, vertexColors: true, roughness: 0.95 });
    return { walls, roofs, edges, wallMat, roofMat };
  }, [buildings, kind]);

  const wallRef = useRef<THREE.Mesh>(null);
  useFrame(() => {
    // 해 질 무렵부터 창에 불이 켜진다 (상가는 조금 더 밝게)
    const m = wallRef.current?.material as THREE.MeshStandardMaterial | undefined;
    if (m) m.emissiveIntensity = envState.night * (apt ? 1.1 : kind === 'ind' ? 0.6 : 1.4);
  });

  if (!walls || !roofs) return null;
  return (
    <group rotation={EXTRUDE_TO_ENU_ROTATION}>
      <mesh ref={wallRef} geometry={walls} material={wallMat} castShadow receiveShadow />
      <mesh geometry={roofs} material={roofMat} castShadow receiveShadow />
      <lineSegments geometry={edges}>
        <lineBasicMaterial color="#59606a" transparent opacity={0.55} />
      </lineSegments>
    </group>
  );
}

export function Buildings({ buildings }: { buildings: Building[] }) {
  const [apts, coms, inds] = useMemo(
    () => [buildings.filter((b) => b.kind === 'APARTMENT'), buildings.filter((b) => b.kind === 'COMMERCIAL'), buildings.filter((b) => b.kind === 'INDUSTRIAL')],
    [buildings],
  );
  return (
    <>
      <BuildingGroup buildings={apts} kind="apt" />
      <BuildingGroup buildings={coms} kind="com" />
      <BuildingGroup buildings={inds} kind="ind" />
    </>
  );
}
