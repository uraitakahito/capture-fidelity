import { defineConfig } from "vitest/config";

// 本物の Chromium (使い捨ての container) に当てる試験。`pnpm run test:e2e` で流す (check には入らない)。
// container を起こすのは test/e2e/stack.ts。試験は、同じ番号の待ち受けを使うので、1 本ずつ流す。
export default defineConfig({
  test: {
    include: ["test/e2e/**/*.e2e.ts"],
    environment: "node",
    globalSetup: ["test/e2e/stack.ts"],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
