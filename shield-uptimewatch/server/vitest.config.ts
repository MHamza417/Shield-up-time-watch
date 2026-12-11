import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 15000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://postgres@localhost:5432/uptimewatch_test',
      REDIS_URL: 'redis://localhost:6379/1',
      JWT_SECRET: 'test-secret-test-secret',
      ADMIN_EMAIL: 'admin@test.local',
      ADMIN_PASSWORD: 'admin12345',
      FRONTEND_URL: 'http://localhost:5173',
      SCHEDULER_ENABLED: 'false',
    },
  },
});
