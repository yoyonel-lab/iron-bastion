# Iron Bastion — Project Rules

- **Mandatory Post-Refactoring Benchmarks & A/B Summary**: After EVERY refactoring, architecture split, or performance change, ALWAYS run reproducible benchmarks (local simulation + `task verify` + `task perf:matrix` on connected Redmi Note 13 Pro+ 5G when reachable) and explicitly present **before vs after A/B numbers** (`FPS`, `1% Low`, `Sim CPU ms`, GC/heap, trace buckets) in the final task summary before requesting commit approval.
- **Explicit Phase/Milestone Framing**: At the start AND end of every phase/item (`A*`, `B*`, `C*`, `D*`), explicitly state **what we aim to achieve** and **why** (`Clean Code/Architecture`, `Performance`, `Design/UX`, `Docs/CI`), plus measurable exit criteria.
- **Taskfile & Quality Gates**: Use `task verify` (or `task qa` + `task doc:check`), maintaining ESLint layer boundaries (`eslint.config.mjs`), cognitive complexity `<= 15`, and `>= 80%` per-file line/branch/function coverage.
