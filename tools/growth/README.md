# `@suss/growth`

Checks how `suss extract` processor time scales when one code pattern grows from `N` to `4N` in TypeScript, Python, Ruby, and Go.

## How it works

1. Each pattern generator takes `N` and emits a small project on disk.
2. `suss extract --no-cache` runs as a child process at `N = 1`, `N`, and `4N` with `process.resourceUsage()` recording child user + system CPU time.
3. Subtracting the `N = 1` processor time removes start-up cost. Growing `4x` in program size may take up to `8x` processor time; quadratic (`16x`) or cubic (`64x`) growth, or hitting the per-run time limit, fails the test.
4. Patterns known to grow past the limit live in `src/knownSlow.ts` with their measured factor and cause. When a fix makes a listed pattern fast again, the test fails so the entry is removed.

## Running

```bash
# Run the Vitest suite against this checkout's built CLI
npm run check:growth

# Print the full table against any built CLI
npm run -w @suss/growth report -- --bin /path/to/packages/cli/dist/bin.js

# Filter to one pattern or language
npm run -w @suss/growth report -- --only identity-reassign
```
