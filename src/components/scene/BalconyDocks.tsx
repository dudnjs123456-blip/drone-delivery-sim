'use client';

/**
 * 가구 발코니 도크: 주문이 진행 중이거나 막 끝난 집의 벽에 받침대 + 상자.
 * 도크는 벽 바깥으로 내민 받침대 끝(드론이 투입하는 지점)까지 이어진다.
 */
import { useSimStore } from '@/store/simStore';
import type { BalconyView } from '@/store/simStore';
import { defaultConfig } from '@/sim/config';

const ARM = defaultConfig.lastMile.balcony.wallOffsetM;

function Dock({ b }: { b: BalconyView }) {
  // 받침대 가운데: 투입 지점에서 벽 쪽으로 반
  const cx = b.point.x - b.normal.x * (ARM / 2);
  const cy = b.point.y - b.normal.y * (ARM / 2);
  // Three.js 에서 ENU (x, y) → (x, -z): 받침대 로컬 +z 가 벽 바깥을 향하도록
  const yaw = Math.atan2(b.normal.x, -b.normal.y);
  const color = b.done ? '#16a34a' : '#d97706';
  return (
    <group position={[cx, b.point.z, -cy]} rotation={[0, yaw, 0]}>
      {/* 받침대 (벽 → 바깥) */}
      <mesh position={[0, -0.6, 0]}>
        <boxGeometry args={[2.4, 0.25, ARM + 0.6]} />
        <meshStandardMaterial color="#475569" />
      </mesh>
      {/* 도크 상자 */}
      <mesh position={[0, 0, ARM / 2 - 0.4]} castShadow>
        <boxGeometry args={[1.6, 1, 1.2]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={b.done ? 0.5 : 0.25} />
      </mesh>
    </group>
  );
}

export function BalconyDocks() {
  const list = useSimStore((s) => s.balconies);
  return (
    <group>
      {list.map((b) => (
        <Dock key={b.orderId} b={b} />
      ))}
    </group>
  );
}
