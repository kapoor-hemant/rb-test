import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    fileParallelism: false, // the board tests share one port
    testTimeout: 20_000,
    hookTimeout: 20_000,
    env: { TZ: "America/Toronto" },
    environmentOptions: {
      jsdom: { url: "http://localhost:4317/", pretendToBeVisual: true },
    },
  },
});
