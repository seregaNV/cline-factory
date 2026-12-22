/**
 * Shared primitives for all cline-factory contracts (schema_version 1).
 *
 * Rules that apply to every contract file:
 *  - Readers MUST ignore unknown keys; writers that rewrite a file MUST keep them
 *    (all top-level objects are `looseObject` for that reason).
 *  - Breaking changes bump `schema_version`; additive changes do not.
 *  - Nothing here ever stores secret values, prompt text, or file contents.
 */
import { z } from "zod";

export const SCHEMA_VERSION = 1 as const;

/** Lowercase slug: service names, section ids, preset names. */
export const Slug = z
	.string()
	.regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "expected a lowercase slug");

export const ServiceName = Slug;

/** Service types are an open set: new ones are added by dropping a prompt module. */
export const KNOWN_SERVICE_TYPES = [
	"node-server",
	"node-worker",
	"node-cron",
	"node-multideploy",
	"vue2",
	"vue3",
	"sdui",
] as const;

export const ServiceType = z
	.string()
	.regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "expected a lowercase type id");

export const CommitHash = z
	.string()
	.regex(/^[0-9a-f]{7,40}$/, "expected a git commit hash");

export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/, "expected sha256 hex");

export const IsoTime = z.iso.datetime({ offset: true });

const isSafeRelative = (p: string): boolean =>
	!p.startsWith("/") &&
	!p.includes("\\") &&
	!p.includes("\0") &&
	!p.split("/").includes("..");

/** Repo-relative path (never absolute, never escaping the repo). */
export const RepoPath = z
	.string()
	.min(1)
	.max(300)
	.refine(isSafeRelative, "must be a repo-relative path without '..'");

/** Repo-relative glob (same safety rules as a path). */
export const RepoGlob = RepoPath;

/** Pointer into code that proves a statement. */
export const Evidence = z.looseObject({
	path: RepoPath,
	line: z.number().int().positive().optional(),
	line_end: z.number().int().positive().optional(),
	symbol: z.string().max(200).optional(),
});
export type Evidence = z.infer<typeof Evidence>;

export const RunStatus = z.enum([
	"ok",
	"failed",
	"cancelled",
	"skipped",
	"partial",
]);
export type RunStatus = z.infer<typeof RunStatus>;

/**
 * Token usage in snake_case. Source: Cline SDK hook payloads
 * (`usage.inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`,
 * `reasoningTokenCount`, `totalCost`), which match the provider's own counts.
 * `reasoning_tokens` is a subset of `output_tokens` (as in LiteLLM's usage object).
 */
export const Usage = z.looseObject({
	input_tokens: z.number().int().nonnegative(),
	output_tokens: z.number().int().nonnegative(),
	reasoning_tokens: z.number().int().nonnegative().optional(),
	cache_read_tokens: z.number().int().nonnegative().optional(),
	cache_write_tokens: z.number().int().nonnegative().optional(),
	total_cost: z.number().nonnegative().optional(),
});
export type Usage = z.infer<typeof Usage>;

const num = (v: unknown): number | undefined =>
	typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;

/** Convert an SDK usage object (camelCase) into our Usage. Returns undefined if unusable. */
export function usageFromSdk(raw: unknown): Usage | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const u = raw as Record<string, unknown>;
	const input = num(u.inputTokens);
	const output = num(u.outputTokens);
	if (input === undefined || output === undefined) return undefined;
	const out: Usage = { input_tokens: input, output_tokens: output };
	const reasoning = num(u.reasoningTokenCount) ?? num(u.reasoningTokens);
	if (reasoning !== undefined) out.reasoning_tokens = reasoning;
	const cr = num(u.cacheReadTokens);
	if (cr !== undefined) out.cache_read_tokens = cr;
	const cw = num(u.cacheWriteTokens);
	if (cw !== undefined) out.cache_write_tokens = cw;
	const cost = num(u.totalCost);
	if (cost !== undefined) out.total_cost = cost;
	return out;
}

export function addUsage(a: Usage | undefined, b: Usage | undefined): Usage {
	const x = a ?? { input_tokens: 0, output_tokens: 0 };
	const y = b ?? { input_tokens: 0, output_tokens: 0 };
	const sum = (p?: number, q?: number) =>
		p === undefined && q === undefined ? undefined : (p ?? 0) + (q ?? 0);
	const out: Usage = {
		input_tokens: x.input_tokens + y.input_tokens,
		output_tokens: x.output_tokens + y.output_tokens,
	};
	const r = sum(x.reasoning_tokens, y.reasoning_tokens);
	if (r !== undefined) out.reasoning_tokens = r;
	const cr = sum(x.cache_read_tokens, y.cache_read_tokens);
	if (cr !== undefined) out.cache_read_tokens = cr;
	const cw = sum(x.cache_write_tokens, y.cache_write_tokens);
	if (cw !== undefined) out.cache_write_tokens = cw;
	const c = sum(x.total_cost, y.total_cost);
	if (c !== undefined) out.total_cost = c;
	return out;
}

/**
 * Cheap guard for free-text fields that end up in logs.
 * Flags credential-looking content (user:pass@host, password=..., long hex/base64 blobs).
 */
export function looksSensitive(text: string): boolean {
	return (
		/:\/\/[^/\s:@]+:[^@\s]+@/.test(text) ||
		/(pass(word)?|passwd|secret|token|api[_-]?key)\s*[=:]\s*\S+/i.test(text) ||
		/\b[A-Za-z0-9+/_-]{40,}={0,2}\b/.test(text)
	);
}

export const SafeText = (max: number) =>
	z
		.string()
		.max(max)
		.refine((s) => !looksSensitive(s), "text looks like it contains a credential");
