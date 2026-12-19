import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: rootDir,
  cacheDir: path.join(rootDir, "node_modules/.vite-vitest"),
  resolve: {
    alias: {
      "@": path.join(rootDir, "src"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Use isolated child processes on Windows to avoid worker-thread runner issues.
    pool: "forks",
    // Prevent Vitest 5's fsModuleCache integrity check from walking up outside
    // the repo into parent lockfiles (e.g. Downloads/node_modules/.package-lock.json).
    fsModuleCache: false,
  },
});
