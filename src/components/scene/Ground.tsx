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
import { type Decor, buildDecor, carColor } from './decor';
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
      lawn: flat(decor.lawns.map(shape), 0.02),
      lot: flat(decor.parking.map(shape), 0.045),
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
      {geo.lawn && (
        <mesh geometry={geo.lawn} receiveShadow>
          <meshStandardMaterial map={t.grass} color="#9cb57c" roughness={1} />
        </mesh>
      )}
      {geo.lot && (
        <mesh geometry={geo.lot} receiveShadow>
          <meshStandardMaterial map={t.asphalt} color="#a3a6aa" roughness={0.9} />
        </mesh>
      )}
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

/** 차 모양: 몸통 + 지붕, 같은 모양을 한 번에 */
const CAR_BODY = new THREE.BoxGeometry(4.4, 0.9, 1.8).translate(0, 0.65, 0);
const CAR_CABIN = new THREE.BoxGeometry(2.4, 0.65, 1.6).translate(-0.2, 1.42, 0);

function CarMeshes({ count, meshRef, cabinRef, shadows }: { count: number; meshRef: React.RefObject<THREE.InstancedMesh | null>; cabinRef: React.RefObject<THREE.InstancedMesh | null>; shadows: boolean }) {
  return (
    <group>
      <instancedMesh ref={meshRef} args={[CAR_BODY, undefined, Math.max(1, count)]} castShadow={shadows} frustumCulled={false}>
        <meshStandardMaterial color="#ffffff" roughness={0.35} metalness={0.4} />
      </instancedMesh>
      <instancedMesh ref={cabinRef} args={[CAR_CABIN, undefined, Math.max(1, count)]} frustumCulled={false}>
        <meshStandardMaterial color="#2b3440" roughness={0.15} metalness={0.6} />
      </instancedMesh>
    </group>
  );
}

function ParkedCars({ decor }: { decor: Decor }) {
  const body = useRef<THREE.InstancedMesh>(null);
  const cabin = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const o = new THREE.Object3D();
    const col = new THREE.Color();
    decor.cars.forEach((c, i) => {
      o.position.set(c.x, 0, -c.y);
      // ENU 방향각 → Three Y 회전 (앞 = +x)
      o.rotation.set(0, c.yaw, 0);
      o.updateMatrix();
      body.current?.setMatrixAt(i, o.matrix);
      cabin.current?.setMatrixAt(i, o.matrix);
      body.current?.setColorAt(i, col.set(carColor(c.color)));
    });
    for (const m of [body.current, cabin.current]) {
      if (!m) continue;
      m.count = decor.cars.length;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }, [decor]);
  if (!decor.cars.length) return null;
  return <CarMeshes count={decor.cars.length} meshRef={body} cabinRef={cabin} shadows={false} />;
}

/** 달리는 차: 도로 중심선을 따라 (끝에 가면 처음으로), 화면만 */
function Traffic({ decor }: { decor: Decor }) {
  const body = useRef<THREE.InstancedMesh>(null);
  const cabin = useRef<THREE.InstancedMesh>(null);
  const lines = useMemo(
    () =>
      decor.roads.map((r) => {
        const cum = [0];
        for (let i = 1; i < r.points.length; i++) cum.push(cum[i - 1] + Math.hypot(r.points[i][0] - r.points[i - 1][0], r.points[i][1] - r.points[i - 1][1]));
        return { pts: r.points, cum, len: cum[cum.length - 1] };
      }),
    [decor],
  );
  const tmp = useMemo(() => ({ o: new THREE.Object3D(), c: new THREE.Color() }), []);
  useLayoutEffect(() => {
    decor.traffic.forEach((t, i) => body.current?.setColorAt(i, new THREE.Color(carColor(t.color))));
    if (body.current?.instanceColor) body.current.instanceColor.needsUpdate = true;
  }, [decor]);
  useFrame(({ clock }) => {
    const b = body.current;
    const c = cabin.current;
    if (!b || !c) return;
    const o = tmp.o;
    const now = clock.elapsedTime;
    decor.traffic.forEach((t, i) => {
      const L = lines[t.road];
      if (!L || L.len < 1) return;
      let s = (t.s0 + t.v * now) % L.len;
      if (s < 0) s += L.len;
      let k = 1;
      while (k < L.cum.length - 1 && L.cum[k] < s) k++;
      const [ax, ay] = L.pts[k - 1];
      const [bx, by] = L.pts[k];
      const seg = L.cum[k] - L.cum[k - 1] || 1;
      const f = (s - L.cum[k - 1]) / seg;
      const ux = (bx - ax) / seg;
      const uy = (by - ay) / seg;
      // 진행 방향 오른쪽 차로 (반대 방향은 반대편)
      const x = ax + (bx - ax) * f + uy * t.lane;
      const y = ay + (by - ay) * f - ux * t.lane;
      const dir = t.v >= 0 ? 1 : -1;
      o.position.set(x, 0, -y);
      o.rotation.set(0, Math.atan2(uy * dir, ux * dir), 0);
      o.updateMatrix();
      b.setMatrixAt(i, o.matrix);
      c.setMatrixAt(i, o.matrix);
    });
    b.count = c.count = decor.traffic.length;
    b.instanceMatrix.needsUpdate = true;
    c.instanceMatrix.needsUpdate = true;
  });
  if (!decor.traffic.length) return null;
  return <CarMeshes count={decor.traffic.length} meshRef={body} cabinRef={cabin} shadows={false} />;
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
      {/* 도심 바닥: 콘크리트 (잔디는 공원·화단에만) */}
      <mesh geometry={base} receiveShadow>
        <meshStandardMaterial map={t.concrete} roughness={1} />
      </mesh>
      <Surfaces decor={decor} />
      <Trees decor={decor} shadows={quality === 'high'} />
      <Lamps decor={decor} />
      <ParkedCars decor={decor} />
      <Traffic decor={decor} />
    </group>
  );
}
