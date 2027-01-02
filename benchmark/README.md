# Agent baseline

Runs a fixed task set through the real chat store and the real engine, then
grades the resulting files or answer in code. It is opt-in and never part of
pull request checks.

Preferred transport is a running akho-backend over the same WebSocket
protocol the frontend uses. Point `AKHO_BACKEND_URL` at the backend origin:

```bash
AKHO_BACKEND_URL=http://127.0.0.1:8090 npm run benchmark:agent
```

Legacy stdio transport remains for a built backend engine in a sibling
checkout at `../akho-backend/out/engine.cjs`, or point `AKHO_ENGINE_PATH`
at a built `out/engine.cjs` elsewhere:

```bash
npm run build --prefix ../akho-backend
npm run benchmark:agent
```

Results are written to `artifacts/agent-benchmark/<time>/`: `report.md`,
`results.json` and one full trace per run. Read a few traces before trusting a
number.

| Variable                    | Default           | Meaning                                               |
| --------------------------- | ----------------- | ----------------------------------------------------- |
| `AKHO_BACKEND_URL`          | none              | Running akho-backend origin, WebSocket transport      |
| `AKHO_ENGINE_PATH`          | sibling checkout  | Legacy stdio path to a built `out/engine.cjs`         |
| `BENCHMARK_PROVIDER`        | `ollama`          | Provider name as in `config.yaml`                     |
| `BENCHMARK_MODEL`           | `lfm3-vl:latest`  | Exact model ID, never a moving alias for cloud models |
| `BENCHMARK_API_KEY`         | none              | Key for a cloud provider                              |
| `BENCHMARK_REPEATS`         | `3`               | Runs per task and mode                                |
| `BENCHMARK_MODES`           | `raw,agent,plan`  | Modes to run                                          |
| `BENCHMARK_TASKS`           | all               | Comma-separated task IDs                              |
| `BENCHMARK_CONTEXT_LENGTH`  | `32768`           | Context length sent to the model                      |
| `BENCHMARK_TIMEOUT_SECONDS` | `300`             | Limit per run                                         |
| `BENCHMARK_LEAN_RULES`      | product behaviour | `off` removes the lean change rules for cloud models  |

`BENCHMARK_AST_GREP=on` tells the agent that `ast-grep` is installed and approves
its read-only searches. `ast-grep` must be on `PATH`. The tasks
`find-two-argument-calls`, `change-signature` and `fill-missing-argument` need
structural search.

`raw` mode sends one request with no system message and no tools. The fixture
files are part of the prompt, and the harness writes the files the model returns
before grading.

Every failed run gets one failure class: `timeout`, `no plan`, `error`,
`false completion`, `denied call`, `no tool call` or `wrong result`.

`artifacts/agent-benchmark/comparison.md` lists every saved run by release,
commit, model and configuration. Run once per model or configuration, and keep
that folder to compare across releases.

Edits inside the temporary workspace, `node --test` and `npm test` are
approved. Every other approval request is declined and the run continues. In
Plan mode a created plan is approved unchanged through the real plan panel.

**False completion** is the share of all runs where the agent ended with
`DONE`, or completed its plan, while the check failed. **Consistency** is the
share of tasks that passed on every repeat.

Cloud runs send the fixture files to the provider. Use only these fixtures.
