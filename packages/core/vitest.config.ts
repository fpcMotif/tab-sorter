import { defineConfig, type TestProjectInlineConfiguration } from "vitest/config";

const root = import.meta.dirname;

// Audited stateless files that may share a worker (no vi.mock, globals or timers).
// New files stay isolated until listed here; efficiency.test.ts mocks ../domain
// and leaks that mock into its neighbours without isolation.
const SHARED_WORKER_TESTS = [
  "dedupe",
  "domain-groups",
  "domain",
  "export",
  "invariants",
  "match",
  "plan",
  "prefs",
  "protocol-error",
  "sort",
  "tab-moves",
  "text",
  "tidy",
  "types",
  "undo",
].map((name) => `tests/${name}.test.ts`);

/** Also spread into the root vitest.config.ts so the repo runs in one Vitest process. */
export const coreProjects: TestProjectInlineConfiguration[] = [
  {
    test: {
      root,
      name: "core",
      environment: "node",
      globals: true,
      exclude: SHARED_WORKER_TESTS,
    },
  },
  {
    test: {
      root,
      name: "core-shared",
      environment: "node",
      globals: true,
      isolate: false,
      include: SHARED_WORKER_TESTS,
    },
  },
];

export default defineConfig({
  test: {
    projects: coreProjects,
    coverage: {
      provider: "v8",
      include: ["*.ts"],
      exclude: ["*.d.ts", "vitest.config.ts"],
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
});
