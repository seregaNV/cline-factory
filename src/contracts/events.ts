/**
 * Run event log: runs/<service>/<run_id>/events.jsonl (one JSON object per line).
 *
 * Written by plugin hooks (afterModel / afterTool / afterRun, start_subagent),
 * never by an LLM. Privacy: events carry names, sizes, durations, digests and
 * token counts only; never prompt text, model output, file contents or env values.
 *
 * Shape = a span tree. Every event has a `span_id`; children point to the parent
 * span. The SDK does not report who spawned whom (`parentAgentId` is null in
 * snapshots), so the plugin records it itself in `agent.start`.
 *
 * Extension points (no migration needed):
 *  - `attrs`: free-form, with well-known optional namespaces for the future task
 *    pipeline (jira, gate, pipeline, review, fix_loop, checks, tier, scm, viz).
 *  - `type`: any `x.<name>` is accepted as a custom event.
 */
import { z } from "zod";
import {
	IsoTime,
	RunStatus,
	SCHEMA_VERSION,
	SafeText,
	ServiceName,
	Sha256,
	Usage,
	addUsage,
} from "./common";
import { StageId } from "./meta";

export const RunKind = z.union([
	z.enum([
		"scan",
		"refresh",
		"verify",
		"link",
		"translate",
		"check",
		"task",
		"ecosystem",
	]),
	z.string().regex(/^x[._-][a-z0-9._-]+$/),
]);

export const RunId = z.string().regex(/^[A-Za-z0-9_.-]{4,80}$/);
export const SpanId = z.string().regex(/^[A-Za-z0-9_.:-]{1,80}$/);

export const AgentRef = z.looseObject({
	agent_id: z.string().optional(),
	/** Orchestrator role: scanner, verifier, linker, assembler, translator, coder... */
	role: z.string().max(40).optional(),
	preset: z.string().max(60).optional(),
	session_id: z.string().optional(),
	conversation_id: z.string().optional(),
	provider_id: z.string().optional(),
	model_id: z.string().optional(),
});
export type AgentRef = z.infer<typeof AgentRef>;

/* ---------- attrs: well-known optional namespaces for future stages ---------- */

const JiraKey = z.string().regex(/^[A-Z][A-Z0-9]+-\d+$/);

export const Attrs = z.looseObject({
	/** Where this event sits in the task pipeline (Plan / Build / Verify / Review / Release...). */
	pipeline: z
		.looseObject({
			stage: z.string().max(60).optional(),
			step: z.string().max(60).optional(),
			zone: z.string().max(40).optional(),
			iteration: z.number().int().nonnegative().optional(),
			work_package: z.string().max(60).optional(),
		})
		.optional(),
	jira: z
		.looseObject({ key: JiraKey, url: z.url().optional() })
		.optional(),
	/** Human or automatic approval gate. */
	gate: z
		.looseObject({
			id: z.string().max(40),
			kind: z.enum(["human-approval", "auto"]).optional(),
			decision: z.enum(["pending", "approved", "rejected", "skipped"]).optional(),
			decided_by: z.string().max(80).optional(),
			comment_ref: z.string().max(200).optional(),
		})
		.optional(),
	review: z
		.looseObject({
			round: z.number().int().nonnegative().optional(),
			reviewer_role: z.string().max(40).optional(),
			verdict: z.enum(["approved", "changes_requested", "skipped"]).optional(),
			findings: z
				.looseObject({
					critical: z.number().int().nonnegative().optional(),
					major: z.number().int().nonnegative().optional(),
					minor: z.number().int().nonnegative().optional(),
				})
				.optional(),
		})
		.optional(),
	fix_loop: z
		.looseObject({
			n: z.number().int().nonnegative(),
			trigger: z.enum(["checks", "tests", "review", "human"]).optional(),
		})
		.optional(),
	checks: z
		.looseObject({
			name: z.string().max(60),
			passed: z.boolean(),
			details_ref: z.string().max(200).optional(),
		})
		.optional(),
	/** Model/review tier that routing chose, and why. */
	tier: z
		.looseObject({ name: z.string().max(40), reason: z.string().max(200).optional() })
		.optional(),
	scm: z
		.looseObject({
			branch: z.string().max(120).optional(),
			commit: z.string().max(40).optional(),
			base_commit: z.string().max(40).optional(),
		})
		.optional(),
	skip_reason: z.string().max(200).optional(),
	/** Hints for the visualizer; it falls back to deriving them from role/stage. */
	viz: z
		.looseObject({
			zone: z.string().max(40).optional(),
			station: z.string().max(60).optional(),
			label: z.string().max(80).optional(),
		})
		.optional(),
});
export type Attrs = z.infer<typeof Attrs>;

/* ---------- events ---------- */

const Base = z.looseObject({
	v: z.literal(SCHEMA_VERSION),
	ts: IsoTime,
	/** Monotonic per run; lets readers order events written by parallel agents. */
	seq: z.number().int().nonnegative(),
	run_id: RunId,
	span_id: SpanId,
	parent_span_id: SpanId.nullable().optional(),
	service: ServiceName.optional(),
	agent: AgentRef.optional(),
	attrs: Attrs.optional(),
});

const DurationMs = z.number().nonnegative().optional();

export const RunStart = Base.extend({
	type: z.literal("run.start"),
	kind: RunKind,
	label: SafeText(200).optional(),
});
export const RunEnd = Base.extend({
	type: z.literal("run.end"),
	status: RunStatus,
	duration_ms: DurationMs,
	usage: Usage.optional(),
});
export const StageStart = Base.extend({
	type: z.literal("stage.start"),
	stage: StageId,
});
export const StageEnd = Base.extend({
	type: z.literal("stage.end"),
	stage: StageId,
	status: RunStatus,
	duration_ms: DurationMs,
	usage: Usage.optional(),
});
export const AgentStart = Base.extend({
	type: z.literal("agent.start"),
	agent: AgentRef.refine((a) => !!a.session_id, "agent.session_id is required"),
	task: z
		.looseObject({
			/** Handoff path or file that carries the task text (not the text itself). */
			ref: z.string().max(200).optional(),
			prompt_sha256: Sha256.optional(),
			prompt_chars: z.number().int().nonnegative().optional(),
		})
		.optional(),
});
export const AgentEnd = Base.extend({
	type: z.literal("agent.end"),
	status: RunStatus,
	iterations: z.number().int().nonnegative().optional(),
	finish_reason: z.string().max(60).optional(),
	duration_ms: DurationMs,
	/** Cumulative per run. Cross-check only: sums use `model.call`, not this. */
	usage: Usage.optional(),
});
export const ModelCall = Base.extend({
	type: z.literal("model.call"),
	iteration: z.number().int().nonnegative(),
	finish_reason: z.string().max(60).optional(),
	/** Per call (SDK `afterModel`). The source of truth for token sums. */
	usage: Usage,
	duration_ms: DurationMs,
});
export const ToolCall = Base.extend({
	type: z.literal("tool.call"),
	tool: z.string().max(80),
	status: z.enum(["ok", "error", "blocked"]),
	duration_ms: DurationMs,
	blocked_reason: SafeText(200).optional(),
	/** Names of input fields only; never values. */
	input_keys: z.array(z.string().max(60)).max(30).optional(),
});
export const Handoff = Base.extend({
	type: z.literal("handoff"),
	op: z.enum(["save", "read"]),
	path: z.string().max(200),
	bytes: z.number().int().nonnegative().optional(),
	found: z.boolean().optional(),
});
export const ArtifactWrite = Base.extend({
	type: z.literal("artifact.write"),
	path: z.string().max(300),
	kind: z.string().max(40),
	bytes: z.number().int().nonnegative().optional(),
});
/** Gate events carry their details in attrs.gate (future pipeline stage). */
export const GateRequest = Base.extend({ type: z.literal("gate.request") });
export const GateDecision = Base.extend({ type: z.literal("gate.decision") });
export const Note = Base.extend({
	type: z.literal("note"),
	message: SafeText(500),
});
export const ErrorEvent = Base.extend({
	type: z.literal("error"),
	code: z.string().max(60).optional(),
	message: SafeText(500),
	fatal: z.boolean().optional(),
});
/** Custom events: type must start with "x." (e.g. "x.sdui.template_scanned"). */
export const ExtensionEvent = Base.extend({
	type: z.string().regex(/^x\.[a-z0-9_.-]+$/),
});

export const KnownEvent = z.discriminatedUnion("type", [
	RunStart,
	RunEnd,
	StageStart,
	StageEnd,
	AgentStart,
	AgentEnd,
	ModelCall,
	ToolCall,
	Handoff,
	ArtifactWrite,
	GateRequest,
	GateDecision,
	Note,
	ErrorEvent,
]);

export const RunEvent = z.union([KnownEvent, ExtensionEvent]);
export type RunEvent = z.infer<typeof RunEvent>;

/** Parse one JSONL line; throws a readable error with the line number. */
export function parseEventLine(line: string, lineNo = 0): RunEvent {
	let json: unknown;
	try {
		json = JSON.parse(line);
	} catch {
		throw new Error(`events.jsonl:${lineNo}: invalid JSON`);
	}
	const res = RunEvent.safeParse(json);
	if (!res.success) {
		throw new Error(`events.jsonl:${lineNo}: ${z.prettifyError(res.error)}`);
	}
	return res.data;
}

export function parseEventLog(text: string): RunEvent[] {
	return text
		.split("\n")
		.map((l, i) => ({ l: l.trim(), i: i + 1 }))
		.filter((x) => x.l.length > 0)
		.map((x) => parseEventLine(x.l, x.i));
}

/** Total usage of a run = sum of model.call events (never of agent.end, to avoid double counting). */
export function sumRunUsage(events: RunEvent[]): Usage {
	let total = addUsage(undefined, undefined);
	for (const e of events) {
		if (e.type === "model.call") total = addUsage(total, (e as { usage: Usage }).usage);
	}
	return total;
}
