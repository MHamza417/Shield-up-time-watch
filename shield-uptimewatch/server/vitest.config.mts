import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 15000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/uptimewatch_test',
      JWT_SECRET: 'test-secret-test-secret',
      ADMIN_EMAIL: 'admin@test.local',
      ADMIN_PASSWORD: 'admin12345',
      FRONTEND_URL: 'http://localhost:5173,http://localhost:5174',
      SCHEDULER_ENABLED: 'false',
    },
  },
});
