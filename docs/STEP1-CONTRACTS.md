# Step 1: contracts (schema_version 1)

Single source of truth: the zod schemas in `src/contracts/`. This document explains
the rules around them. JSON Schemas for non-TS consumers are generated into `schemas/`.

## 1. Principles

1. **Evidence or it is not a fact.** Every link, claim and recipe points to `path` (+ `line`).
2. **Scripts do what scripts can.** Counting, path checks, diffs, index building, token sums:
   deterministic code. LLMs do judgement only.
3. **The plugin writes logs, not the LLM.** Hooks emit events; agents never author them.
4. **No secrets, no content in logs.** Names, sizes, durations, digests, token counts only.
5. **Forward compatible.** Readers ignore unknown keys; rewriters preserve them. Additive
   changes keep `schema_version`; breaking changes bump it.
6. **English for agents.** Everything agents read is English. `ai_docs/ua/` is a
   developer-only copy that agents must never rely on.

## 2. Layout

Service repo (committed on `prod` together with the code):

```
ai_docs/
  NAV.md                  compact summary, 100-150 lines (always loaded first)
  PROJECT_MAP.md          detailed map (loaded on demand, by section)
  meta.json               state, commit, prompt version, section dependencies   -> Meta
  scan/
    STATE.md              optional human-readable progress (small)
    notes-*.md            per-session notes
    claims.json           verifiable statements                                 -> ClaimsFile
  ua/                     Ukrainian copy for developers
```

Plugin repo `cline-factory/` (symlinked into `~/.cline/plugins/`):

```
src/contracts/            schemas (this package)
ecosystem/
  env-index.json          allow-listed host/port variables                      -> EnvIndex
  services/<name>.yaml    one file per service                                  -> EcosystemService
  INDEX.md                GENERATED; plus generated reverse indexes
runs/<service>/<run_id>/events.jsonl                                            -> RunEvent per line
tasks/<service>/<task_id>/{task.json,prompt.md,summary.md,details.md}           -> TaskLog
prompts/  agents/  scripts/  schemas/
```

`SERVICES_ROOT` (plugin setting) is the folder that contains all service repos;
`repo_dir` in ecosystem files is relative to it. No absolute paths in any contract.

## 3. Freshness and refresh (option A)

- Scans run **only from `prod`, only committed state**, in a temporary `git worktree`
  of `prod`; the developer's working tree is never read.
- A task never edits the map. Structural changes go to `pending_map_changes` in the task
  log. The map is refreshed after the changes reach `prod`.
- **Cheap check (no LLM):** `changed = git diff --name-only <scanned_commit>..prod`,
  excluding `ai_docs/**` (map commits must not make the map look stale).
  A section is `stale` when a changed file matches one of its `depends_on` globs;
  `stale_files` lists them. Nothing matched: `fresh` and `verified_at_commit` advances.
- If `scanned_commit` is not reachable (rebase, squash): compare `depends_digest`
  (sha256 over the git blob ids of the files matched by `depends_on`). Different or
  impossible to compute: section is `unknown`; refresh it.
- **Refresh** re-runs only the stages that produce stale sections, then re-verifies
  their claims, then updates `meta.json` (`history`, `scan.scanned_commit`,
  `sections[].status`). Changes made by developers without AI are handled the same way.
- Before an AI task: run the cheap check; if sections are stale, tell the user and offer
  a refresh.

## 4. Event log

One JSON object per line; order by `seq` (monotonic per run), not by file position:
parallel agents interleave.

### 4.1 Span model

`span_id` identifies a node; `parent_span_id` points to its parent. Typical tree:

```
run ─ stage.scan.A ─ agent.<session> ─ model.<session>.<n>
                                     ─ tool.<session>.<n>
                                     ─ handoff.<n>
    ─ stage.link ─ ...
```

The SDK does **not** report the parent of a subagent (`parentAgentId` is null in hook
snapshots); the plugin records it in `agent.start` at the moment `start_subagent` runs.

### 4.2 Event types

| type | required fields (besides base) | source |
|---|---|---|
| `run.start` / `run.end` | `kind` / `status` | orchestrator |
| `stage.start` / `stage.end` | `stage` (+ `status`) | orchestrator |
| `agent.start` | `agent.session_id`; optional `task.ref`, `task.prompt_sha256` | `start_subagent` |
| `agent.end` | `status`; optional `iterations`, `usage` (cumulative) | `afterRun` |
| `model.call` | `iteration`, `usage` (per call) | `afterModel` |
| `tool.call` | `tool`, `status` ok / error / blocked; `duration_ms` | `afterTool`, `beforeTool` (blocked) |
| `handoff` | `op`, `path` | `save_handoff` / `read_handoff` |
| `artifact.write` | `path`, `kind` | plugin tools / scripts |
| `gate.request` / `gate.decision` | none (details in `attrs.gate`) | future pipeline |
| `note` / `error` | `message` | any |
| `x.<name>` | none | custom extensions |

Base fields: `v`, `ts`, `seq`, `run_id`, `span_id`, optional `parent_span_id`, `service`,
`agent`, `attrs`.

### 4.3 Tokens

- Source of truth: `model.call.usage`. **Sums use only `model.call`**; `agent.end.usage` is
  cumulative per run and exists to cross-check (never add them together).
- Field mapping from the SDK: `inputTokens`->`input_tokens`, `outputTokens`->`output_tokens`,
  `reasoningTokenCount`->`reasoning_tokens` (subset of output), `cacheReadTokens`,
  `cacheWriteTokens`, `totalCost`. Counts were verified to match the LiteLLM proxy's.
- Cost is 0 for the corporate model; show tokens and time in the viewer.

### 4.4 `attrs` namespaces for the future task pipeline (all optional)

| key | fields |
|---|---|
| `pipeline` | `stage`, `step`, `zone`, `iteration`, `work_package` |
| `jira` | `key` (e.g. `CST-2304`), `url` |
| `gate` | `id`, `kind` (human-approval / auto), `decision` (pending / approved / rejected / skipped), `decided_by`, `comment_ref` |
| `review` | `round`, `reviewer_role`, `verdict`, `findings {critical, major, minor}` |
| `fix_loop` | `n`, `trigger` (checks / tests / review / human) |
| `checks` | `name`, `passed`, `details_ref` |
| `tier` | `name`, `reason` (model/review tier chosen by routing) |
| `scm` | `branch`, `commit`, `base_commit` |
| `skip_reason` | why a step was skipped (saves tokens) |
| `viz` | `zone`, `station`, `label` (hints for the visualizer; it derives defaults from `role`/`stage`) |

Any other key is allowed (`attrs` is open). Custom event types start with `x.`.

### 4.5 Privacy rules (enforced by schema where possible)

No prompt text, model output, file contents or env values. Prompts are referenced by
`prompt_sha256`/`prompt_chars`; tool inputs by key names (`input_keys`). Free-text fields
(`note.message`, `error.message`, `blocked_reason`) are refused if they look like credentials
(`user:pass@host`, `password=...`, long token-like strings).

## 5. Claims and verification

`claims.json` lists every verifiable statement of the map, each with `evidence`.

- **Deterministic claims** carry a `check`: `file_exists`, `grep_count` (regex over a file or
  glob, exact number or `{min,max}`), `line_contains` (file, line, regex), `json_value`
  (RFC 6901 pointer with `equals` / `matches` / `exists`). A script runs **all** of them,
  with timeouts, on the `prod` worktree. The first self-check of the sample scan found errors in
  6 of 10 sampled statements, mostly counts and line numbers: exactly what this covers.
- **Semantic claims** are judged by the Verifier (clean context). Selection is deterministic:
  every `recipe`/`critical` claim, plus per section `perSection` (default 1) claims starting at
  `sha256(commit:section) mod n` over the id-sorted list (`selectSemanticClaims`). The scanner
  cannot steer it.
- Results go to `meta.json.verification`; failed claims are fixed in the map and re-run.

## 6. Environment variables and the config service

Layers, strongest first:

1. **Agents never open the config service.** A script run by a human builds
   `ecosystem/env-index.json` from `docker-compose.yml` (`hostname:` directives) and
   `SECRETS_DEV.env`, keeping only allowed variables. The service is read-only for the script too.
2. `resolve_env(NAME)` (plugin tool) checks the **name** with the policy, then answers from
   `env-index.json` only.
3. A `beforeTool` hook blocks `read_files`, `editor`, `apply_patch`, `run_commands`,
   `search_codebase` calls that touch the config service by path or by file name
   (`SECRETS*`, `*.env`). Verified: hooks fire inside subagent sessions too.
4. Recommended: OS permissions or a sandbox so the agent process cannot read the config folder
   at all (string matching cannot stop `cd` + glob tricks).

Name policy: must match `^[A-Z][A-Z0-9_]*$`; **denied** if it contains `_USER` or `_PASS`
(covers `_USERNAME`, `_PASSWORD`) or starts with `USER_`, `USERNAME_`, `PASS_`, `PASSWORD_`;
**allowed** only with suffix `_HOSTNAME`, `_HOST` or `_PORT`. Values must be a plain
`host[:port]` or a number; URLs and `user:pass@host` go to `needs_review` (name only).
A naive `KEY` substring rule would wrongly drop `KEYDB_HOST`, so it is not used.
Unresolvable variables or links become `unresolved` entries: the orchestrator asks the user
once and records `added` / `skipped`.

## 7. Ecosystem map

One YAML file per service: scans of different services never touch the same file, so there are
no merge conflicts. Per service: `summary`, `hostname_env`, `instances`, `nav` pointer,
`scanned`, and evidence-backed lists: `depends_on` (REST/SDUI calls), `queues` (publisher/consumer
matched by queue name), `stores` (sql, mongo, elasticsearch, redis, keydb, memcached),
`contracts`, `unresolved`. Each link has `resolution`: `confirmed`, `assumed` or `unresolved`.

A script generates `INDEX.md` and reverse indexes (who publishes/consumes a queue, who uses an
index or database, which service owns an env var). Never hand-edit generated files.

## 8. Task log

`tasks/<service>/<task_id>/`: `task.json` (metadata: base commit on `prod`, work branch, head
commit, prompt hash, `prompt_version`, `plugin_version`, short summary, `changed_files` from
`git diff`, `pending_map_changes`, `map.refresh_required`, `run_ids`, usage), `prompt.md`
(original prompt), `summary.md`, `details.md` (what and how). Event logs stay in `runs/`;
the task links to them by `run_ids`.

`prompt_version` = `<semver>+<first 8 hex of sha256 over the prompts directory>`.

## 9. Not in Step 1 (deferred)

SDUI and Vue type modules; Ukrainian translation stage; the visualizer (it will read
`events.jsonl` and use `attrs.viz` hints); real hook/tool code; a hard-isolation setup for the
config folder. Session context budgets are configurable (the model processed prompts above
81,920 tokens in tests, so the LiteLLM `max_input_tokens` is not the real limit; confirm the real
limit with the team that runs the model).

## 10. Using this package

```
npm i -D typescript tsx @types/node          # zod and yaml are already plugin deps
npx tsc -p tsconfig.contracts.json           # typecheck
npx tsx scripts/validate-examples.ts         # examples vs schemas
node --import tsx --test tests/*.test.ts     # unit tests
npx tsx scripts/gen-json-schema.ts           # regenerate schemas/*.json
```

The plugin's current `tsconfig.json` extends `../../tsconfig.json` (inside the SDK repo) and will not
work standalone; use `tsconfig.contracts.json` for the contracts and give the plugin its own config.
