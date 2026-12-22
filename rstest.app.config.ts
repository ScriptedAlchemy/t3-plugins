import { defineConfig } from "@rstest/core";

export default defineConfig({
  include: ["test/app/**/*.test.ts"],
  hookTimeout: 360_000,
  testTimeout: 240_000,
});
