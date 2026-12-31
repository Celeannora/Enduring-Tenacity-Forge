import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    environmentOptions: { jsdom: { url: "http://localhost/" } },
    globals: true,
    testTimeout: 60000, // deck generation tests exceed 5s when the whole suite runs in parallel
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/__tests__/**/*.test.{ts,tsx}"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "json-summary", "json"],
      include: ["src/**"],
      exclude: ["src/**/__tests__/**", "src/test/**", "src/**/*.test.{ts,tsx}"],
    },
  },
});
