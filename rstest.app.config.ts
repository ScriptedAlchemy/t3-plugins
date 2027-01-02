import { defineConfig } from "@rstest/core";

export default defineConfig({
  include: ["test/app/**/*.test.ts"],
  hookTimeout: 360_000,
  testTimeout: 240_000,
  // Each journey starts workers and a browser tab on the same T3 server.
  maxConcurrency: 2,
});
