---
title: "Lint and format: bun lint and bun fmt"
description: "How the repository lints and formats, and the timings taken when it moved from oxlint and oxfmt."
lastVerified: 2026-12-29
paths:
  - package.json
  - .oxlintrc.json
  - .oxfmtrc.json
  - lefthook.yml
  - scripts/bench-toolchain.ts
  - scripts/require-bun.sh
---

## What it does

Lint and format run on Bun's built-in `bun lint` and `bun fmt` (Bun 1.5.0). `bun run lint`,
`bun run format` and `bun run format:check` are what the git hooks and CI call.

## How it works

Both read the oxlint and oxfmt configuration files at the repository root. To repeat the
measurement below, run `bun scripts/bench-toolchain.ts`.

Measured on an Apple M4 Pro (12 cores, 24 GB, macOS arm64, Node 24.21.0). Median wall time of 30
runs per command, process start-up included, with the tools alternating within each round. The
repository had 2,395 hand-written JS/TS files (417k lines). `oxlint` and `bun lint` each reported
2,399 files; `bun fmt` and oxfmt 0.85.0 checked 3,312, oxfmt 0.19.0 checked 3,310.

| Task         | Tool                           |  Median |     Min |     Max |
| ------------ | ------------------------------ | ------: | ------: | ------: |
| lint         | oxlint 1.43.0 (was installed)  |  112 ms |   99 ms |  125 ms |
| lint         | oxlint 1.100.0 (newest)        |  142 ms |  114 ms |  162 ms |
| lint         | bun lint 1.5.0                 |   60 ms |   59 ms |   73 ms |
| format check | oxfmt 0.19.0 (was installed)   | 1600 ms | 1504 ms | 1875 ms |
| format check | oxfmt 0.85.0 (newest)          |  265 ms |  250 ms |  313 ms |
| format check | bun fmt 1.5.0                  |   64 ms |   62 ms |   88 ms |
| CI check     | oxlint 1.43.0 and oxfmt 0.19.0 | 1754 ms | 1645 ms | 1948 ms |
| CI check     | `lint` and `format:check`      |  160 ms |  157 ms |  196 ms |

- Lint: 1.9 times as fast as the oxlint that was installed (52 ms less).
- Format check: 25 times as fast (1.5 s less), or 4.1 times against the newest oxfmt (201 ms less).
- The whole check: 11 times as fast (1.6 s less). This is on the machine above, not a CI runner.
  Its "after" time includes the Bun version guard in each script.

Another pass gave medians within 10 ms, except oxfmt 0.19.0 and the old CI check (within 70 ms).
The load average was 7 when the pass started and 17 when it ended, largely the benchmark itself.

## Decisions

- **`bun lint` and `bun fmt` replace oxlint and oxfmt**: one tool fewer to install and faster
  checks. Rejected: upgrading to the newest oxlint and oxfmt, which closes much of the format gap
  but keeps two dependencies. Reopen if `bun lint` drops a rule the repository depends on.
- **The change keeps today's findings.** Seven rules that `bun lint` reports and oxlint 1.43.0
  did not are off: `eslint/no-misleading-character-class`, `react/globals`,
  `react/immutability`, `react/preserve-manual-memoization`, `react/purity`, `react/refs` and
  `react/set-state-in-effect`. Turning them on is a separate decision.
- **`embeddedLanguageFormatting` is `"off"`**, so code inside Markdown and MDX is left alone.
- **One format configuration.** The desktop app's own `.oxfmtrc.json` is gone: `bun fmt` applies
  the nearest file, so it would have replaced the root one for that app.

## Gotchas

- With a `lint` script in `package.json`, `bun lint` runs the script. Scripts and hooks pass
  `--no-script`.
- A Bun older than 1.5.0 ignores that flag and runs the script again, without end. Every script and
  hook goes through `scripts/require-bun.sh`, which stops with "Run: bun upgrade" instead.
- A run whose files are all ignored fails without `--no-error-on-unmatched-pattern`, which the
  hooks pass.
- The newest releases agree with Bun on the files as they are now: oxlint 1.100.0 reports the same
  32 warnings, and oxfmt 0.85.0 reports no difference.
- oxlint and oxfmt are Node scripts, so their times include Node start-up.
- Parity is not exact for formatting. `bun fmt` rewrote 26 TypeScript files and 30 Markdown files
  that oxfmt 0.19.0 accepted, and the old formatter rejects them now. The benchmark counts that
  run: it checks every file. Against oxlint 1.43.0, one finding was new (an unused parameter,
  renamed) and the rest matched.
- The type-aware rules in `.oxlintrc.json` run in neither tool without type-aware mode.
