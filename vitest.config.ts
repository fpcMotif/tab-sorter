import { defineConfig } from "vitest/config";

import { coreProjects } from "./packages/core/vitest.config";

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: {
          // src/lib never touches the DOM, so it skips creating one per file.
          name: "lib",
          globals: true,
          environment: "node",
          dir: "src/lib",
          include: ["**/*.test.ts"],
          setupFiles: ["./vitest.setup.ts"],
        },
      },
      {
        extends: true,
        test: {
          // Everything else under src, so new test files are never dropped.
          name: "ui",
          globals: true,
          environment: "happy-dom",
          dir: "src",
          include: ["**/*.test.{ts,tsx}"],
          exclude: ["lib/**/*.test.ts"],
          setupFiles: ["./vitest.setup.ts", "./vitest.setup.dom.ts"],
        },
      },
      ...coreProjects,
    ],
    coverage: {
      provider: "v8",
      include: ["src/lib/**/*.ts", "packages/core/*.ts"],
      exclude: ["**/*.d.ts", "**/*.test.ts", "packages/core/vitest.config.ts"],
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
  resolve: {
    alias: {
      // The WXT tsconfig also declares ~/, @@/, ~~/ alias families; mirror them here if ever used.
      "@/": new URL("./src/", import.meta.url).pathname,
    },
  },
});
