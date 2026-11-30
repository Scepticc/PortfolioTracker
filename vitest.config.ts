import { defineConfig } from "vitest/config";

// Plain Vitest (no Vite plugins): unit tests run in Node, integration tests drive the real
// Worker against a local D1 + KV from Wrangler's platform proxy.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
