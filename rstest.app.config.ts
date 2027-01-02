import { defineConfig } from "@rstest/core";

export default defineConfig({
  include: ["test/app/**/*.test.ts"],
  hookTimeout: 360_000,
  testTimeout: 240_000,
  // Each journey starts workers and a browser tab on the same T3 server.
  maxConcurrency: 2,
  // Every file starts its own T3 servers and browser. GitHub's runners have four cores, and six files at
  // once made clicks time out there.
  ...(process.env.CI && { pool: { maxWorkers: 3 } }),
});
