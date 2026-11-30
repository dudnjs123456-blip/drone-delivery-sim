import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // 기존 테스트는 항상 가상 단지 기준이다 (활성 지도가 실제 지도여도)
    env: { NEXT_PUBLIC_MAP: 'virtual' },
  },
});
