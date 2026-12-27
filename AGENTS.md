Run from repo root:
- `bun run format:check`
- `bun run lint`
- `bun run check-types`
- `bun run test:coverage`
- `bun run check:doctor`
- `bun run build`

`bun run check` runs all of the above (checks in parallel, then the build). It must pass before finishing.

While editing, use the narrowest command that covers the change:
- `bun run check-types`
- `bunx vitest run --project <lib|ui|core|core-shared>`, or `bunx vitest run <file>`

Tests run from the root `vitest.config.ts` in one process:
- `lib` has no DOM; `ui` uses happy-dom.
- Core test files are isolated by default. Add one to `SHARED_WORKER_TESTS` in `packages/core/vitest.config.ts` only if it has no `vi.mock`, globals or timers.
