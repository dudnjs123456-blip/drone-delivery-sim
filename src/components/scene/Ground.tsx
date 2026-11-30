'use client';

/**
 * 땅: 잔디 바탕, 도로(아스팔트 + 중앙선), 건물 둘레 보도, 스테이션 광장, 물, 공원, 가로수, 가로등.
 * 같은 종류는 한 메시(또는 인스턴스)로 합쳐 그린다. 품질 설정에 따라 나무 수·그림자를 줄인다.
 */
import { useFrame } from '@react-three/fiber';
import { useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { defaultMap } from '@/sim/map/defaultMap';
import type { Vec2Tuple } from '@/sim/types';
import { useViewStore } from '@/store/viewStore';
import { type Decor, buildDecor } from './decor';
import { envState } from './SceneEnvironment';
import { textures } from './textures';

/** ENU 평면 도형 → 땅 위 높이 h 의 Three geometry (UV = 월드 m) */
function flat(shapes: THREE.Shape[], h: number): THREE.BufferGeometry | null {
  if (!shapes.length) return null;
  const parts = shapes.map((s) => new THREE.ShapeGeometry(s));
  const g = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!g) return null;
  g.rotateX(-Math.PI / 2);
  g.translate(0, h, 0);
  return g;
}
const shape = (poly: readonly Vec2Tuple[]) => new THREE.Shape(poly.map(([x, y]) => new THREE.Vector2(x, y)));

/** 도로 중심선 → 사각형 구간 + 꺾이는 곳 원 (이음매가 벌어지지 않게) */
function roadShapes(points: readonly Vec2Tuple[], w: number): THREE.Shape[] {
  const out: THREE.Shape[] = [];
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    const l = Math.hypot(bx - ax, by - ay);
    if (l < 0.01) continue;
    const nx = (-(by - ay) / l) * (w / 2);
    const ny = ((bx - ax) / l) * (w / 2);
    out.push(shape([[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]]));
  }
  for (let i = 1; i < points.length - 1; i++) {
    const s = new THREE.Shape();
    s.absarc(points[i][0], points[i][1], w / 2, 0, Math.PI * 2, false);
    out.push(s);
  }
  return out;
}

/** 중앙선 점선 */
function laneShapes(points: readonly Vec2Tuple[]): THREE.Shape[] {
  const out: THREE.Shape[] = [];
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    const l = Math.hypot(bx - ax, by - ay);
    const ux = (bx - ax) / l;
    const uy = (by - ay) / l;
    for (let t = 2; t + 3 < l; t += 9) {
      const x = ax + ux * t;
      const y = ay + uy * t;
      out.push(shape([[x - uy * 0.15, y + ux * 0.15], [x + ux * 3 - uy * 0.15, y + uy * 3 + ux * 0.15], [x + ux * 3 + uy * 0.15, y + uy * 3 - ux * 0.15], [x + uy * 0.15, y - ux * 0.15]]));
    }
  }
  return out;
}

function Surfaces({ decor }: { decor: Decor }) {
  const geo = useMemo(() => {
    const roads = decor.roads.filter((r) => r.kind !== 'path');
    return {
      sidewalk: flat(decor.sidewalks.map(shape), 0.05),
      plaza: flat(decor.areas.filter((a) => a.kind === 'plaza' || a.kind === 'parking').map((a) => shape(a.polygon)), 0.06),
      park: flat(decor.areas.filter((a) => a.kind === 'park').map((a) => shape(a.polygon)), 0.03),
      water: flat(decor.areas.filter((a) => a.kind === 'water').map((a) => shape(a.polygon)), 0.04),
      path: flat(decor.roads.filter((r) => r.kind === 'path').flatMap((r) => roadShapes(r.points, r.widthM)), 0.07),
      road: flat(roads.flatMap((r) => roadShapes(r.points, r.widthM)), 0.08),
      lane: flat(roads.filter((r) => r.kind !== 'service').flatMap((r) => laneShapes(r.points)), 0.1),
    };
  }, [decor]);
  const t = textures();
  return (
    <group>
      {geo.park && (
        <mesh geometry={geo.park} receiveShadow>
          <meshStandardMaterial map={t.grass} color="#6f9a55" roughness={1} />
        </mesh>
      )}
      {geo.water && (
        <mesh geometry={geo.water} receiveShadow>
          <meshStandardMaterial color="#3d6f8e" roughness={0.12} metalness={0.35} />
        </mesh>
      )}
      {geo.sidewalk && (
        <mesh geometry={geo.sidewalk} receiveShadow>
          <meshStandardMaterial map={t.paving} roughness={0.95} />
        </mesh>
      )}
      {geo.plaza && (
        <mesh geometry={geo.plaza} receiveShadow>
          <meshStandardMaterial map={t.paving} color="#d8d2c8" roughness={0.95} />
        </mesh>
      )}
      {geo.path && (
        <mesh geometry={geo.path} receiveShadow>
          <meshStandardMaterial color="#c9b99a" roughness={1} />
        </mesh>
      )}
      {geo.road && (
        <mesh geometry={geo.road} receiveShadow>
          <meshStandardMaterial map={t.asphalt} roughness={0.9} />
        </mesh>
      )}
      {geo.lane && (
        <mesh geometry={geo.lane}>
          <meshStandardMaterial color="#e8d58a" roughness={0.8} />
        </mesh>
      )}
    </group>
  );
}

function Trees({ decor, shadows }: { decor: Decor; shadows: boolean }) {
  const trunk = useRef<THREE.InstancedMesh>(null);
  const crown = useRef<THREE.InstancedMesh>(null);
  const n = decor.trees.length;
  useLayoutEffect(() => {
    const o = new THREE.Object3D();
    const col = new THREE.Color();
    decor.trees.forEach((tr, i) => {
      o.position.set(tr.x, 1.6 * tr.s, -tr.y);
      o.scale.set(tr.s, tr.s, tr.s);
      o.rotation.set(0, tr.tone * 6.28, 0);
      o.updateMatrix();
      trunk.current?.setMatrixAt(i, o.matrix);
      o.position.set(tr.x, 4.4 * tr.s, -tr.y);
      o.scale.set(tr.s * (0.9 + tr.tone * 0.3), tr.s, tr.s * (0.9 + (1 - tr.tone) * 0.3));
      o.updateMatrix();
      crown.current?.setMatrixAt(i, o.matrix);
      // 초록 톤 다양 (늦가을이라 일부는 노랗게)
      col.setHSL(tr.tone < 0.15 ? 0.11 : 0.26 + tr.tone * 0.08, 0.45, 0.28 + tr.tone * 0.1);
      crown.current?.setColorAt(i, col);
    });
    for (const m of [trunk.current, crown.current]) {
      if (!m) continue;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }, [decor]);
  if (!n) return null;
  return (
    <group>
      <instancedMesh ref={trunk} args={[undefined, undefined, n]} castShadow={shadows}>
        <cylinderGeometry args={[0.18, 0.26, 3.2, 6]} />
        <meshStandardMaterial color="#5b4636" roughness={1} />
      </instancedMesh>
      <instancedMesh ref={crown} args={[undefined, undefined, n]} castShadow={shadows} receiveShadow>
        <icosahedronGeometry args={[2.4, 1]} />
        <meshStandardMaterial color="#ffffff" roughness={0.95} flatShading />
      </instancedMesh>
    </group>
  );
}

function Lamps({ decor }: { decor: Decor }) {
  const pole = useRef<THREE.InstancedMesh>(null);
  const head = useRef<THREE.InstancedMesh>(null);
  const glow = useRef<THREE.MeshStandardMaterial>(null);
  const n = decor.lamps.length;
  useLayoutEffect(() => {
    const o = new THREE.Object3D();
    decor.lamps.forEach((l, i) => {
      o.position.set(l.x, 3.5, -l.y);
      o.rotation.set(0, l.yaw, 0);
      o.scale.set(1, 1, 1);
      o.updateMatrix();
      pole.current?.setMatrixAt(i, o.matrix);
      o.position.set(l.x, 7.1, -l.y);
      o.updateMatrix();
      head.current?.setMatrixAt(i, o.matrix);
    });
    for (const m of [pole.current, head.current]) if (m) m.instanceMatrix.needsUpdate = true;
  }, [decor]);
  useFrame(() => {
    // 해가 지면 켜진다
    if (glow.current) glow.current.emissiveIntensity = envState.night * 3 + envState.cloud * 0.3;
  });
  if (!n) return null;
  return (
    <group>
      <instancedMesh ref={pole} args={[undefined, undefined, n]}>
        <cylinderGeometry args={[0.08, 0.12, 7, 6]} />
        <meshStandardMaterial color="#5d646b" />
      </instancedMesh>
      <instancedMesh ref={head} args={[undefined, undefined, n]}>
        <boxGeometry args={[1.1, 0.25, 0.45]} />
        <meshStandardMaterial ref={glow} color="#f2efe6" emissive="#ffd28a" emissiveIntensity={0} />
      </instancedMesh>
    </group>
  );
}

export function Ground() {
  const quality = useViewStore((s) => s.quality);
  const map = defaultMap;
  const density = quality === 'high' ? 1 : quality === 'medium' ? 0.5 : 0.15;
  const decor = useMemo(() => buildDecor(map, density), [map, density]);
  const { minX, minY, maxX, maxY } = map.bounds;
  // 텍스처가 m 단위로 반복되도록 평면도 도형으로 만든다 (UV = 월드 m)
  const base = useMemo(() => flat([shape([[minX - 400, minY - 400], [maxX + 400, minY - 400], [maxX + 400, maxY + 400], [minX - 400, maxY + 400]])], -0.05)!, [minX, minY, maxX, maxY]);
  const t = textures();
  return (
    <group>
      {/* 바탕 잔디: 지도 영역 + 주변 여백 */}
      <mesh geometry={base} receiveShadow>
        <meshStandardMaterial map={t.grass} roughness={1} />
      </mesh>
      <Surfaces decor={decor} />
      <Trees decor={decor} shadows={quality === 'high'} />
      <Lamps decor={decor} />
    </group>
  );
}
