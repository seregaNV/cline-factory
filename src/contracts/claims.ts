/**
 * ai_docs/scan/claims.json: every verifiable statement of the map, as data.
 *
 *  - `deterministic` claims carry a machine check; a script verifies ALL of them
 *    (no LLM, no sampling). These are the numbers, paths and line references
 *    that models get wrong most often.
 *  - `semantic` claims need judgement; the Verifier agent checks a
 *    deterministically chosen subset (see selectSemanticClaims).
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import {
	CommitHash,
	Evidence,
	RepoGlob,
	RepoPath,
	SCHEMA_VERSION,
	ServiceName,
	Slug,
} from "./common";

const Pattern = z.string().min(1).max(300);
const Flags = z.string().regex(/^[imsu]*$/).optional();

const CountExpected = z.union([
	z.number().int().nonnegative(),
	z
		.looseObject({
			min: z.number().int().nonnegative().optional(),
			max: z.number().int().nonnegative().optional(),
		})
		.refine((o) => o.min !== undefined || o.max !== undefined, "min or max required"),
]);

export const FileExists = z.looseObject({
	type: z.literal("file_exists"),
	path: RepoPath,
	expected: z.boolean().default(true),
});
export const GrepCount = z.looseObject({
	type: z.literal("grep_count"),
	/** File or glob; the count is the number of matching lines across all matched files. */
	path: RepoGlob,
	pattern: Pattern,
	flags: Flags,
	expected: CountExpected,
});
export const LineContains = z.looseObject({
	type: z.literal("line_contains"),
	path: RepoPath,
	line: z.number().int().positive(),
	pattern: Pattern,
	flags: Flags,
});
export const JsonValue = z.looseObject({
	type: z.literal("json_value"),
	path: RepoPath,
	/** RFC 6901 JSON Pointer, e.g. "/dependencies/express". */
	pointer: z.string().regex(/^(\/[^/]*)*$/),
	expect: z.union([
		z.looseObject({ equals: z.union([z.string(), z.number(), z.boolean(), z.null()]) }),
		z.looseObject({ matches: Pattern }),
		z.looseObject({ exists: z.boolean() }),
	]),
});

export const Check = z.discriminatedUnion("type", [
	FileExists,
	GrepCount,
	LineContains,
	JsonValue,
]);
export type Check = z.infer<typeof Check>;

const ClaimBase = z.looseObject({
	id: z.string().regex(/^[A-Za-z0-9_.-]{1,60}$/),
	section: Slug,
	text: z.string().min(5).max(400),
	evidence: z.array(Evidence).min(1),
	/** Claims inside "how to add X" recipes are ALWAYS verified. */
	recipe: z.boolean().optional(),
	critical: z.boolean().optional(),
});

export const DeterministicClaim = ClaimBase.extend({
	kind: z.literal("deterministic"),
	check: Check,
});
export const SemanticClaim = ClaimBase.extend({
	kind: z.literal("semantic"),
	/** What the Verifier should confirm, in one sentence. */
	rubric: z.string().max(300).optional(),
});

export const Claim = z.discriminatedUnion("kind", [
	DeterministicClaim,
	SemanticClaim,
]);
export type Claim = z.infer<typeof Claim>;

export const ClaimsFile = z
	.looseObject({
		schema_version: z.literal(SCHEMA_VERSION),
		service: ServiceName,
		scanned_commit: CommitHash,
		claims: z.array(Claim).min(1),
	})
	.superRefine((f, ctx) => {
		const seen = new Set<string>();
		f.claims.forEach((c, i) => {
			if (seen.has(c.id)) {
				ctx.addIssue({
					code: "custom",
					path: ["claims", i, "id"],
					message: `duplicate claim id "${c.id}"`,
				});
			}
			seen.add(c.id);
		});
	});
export type ClaimsFile = z.infer<typeof ClaimsFile>;

export interface SelectOptions {
	/** Semantic claims drawn per section, beyond recipe/critical ones. Default 1. */
	perSection?: number;
}

/**
 * Deterministic choice of semantic claims for the Verifier.
 * Always: every recipe and critical claim. Plus, per section, `perSection`
 * claims starting at index sha256(commit + ":" + section) mod n over the
 * id-sorted list. Same commit + same claims => same selection, and the
 * scanner cannot influence it by picking "easy" claims.
 */
export function selectSemanticClaims(
	file: ClaimsFile,
	opts: SelectOptions = {},
): Claim[] {
	const perSection = opts.perSection ?? 1;
	const semantic = file.claims.filter((c) => c.kind === "semantic");
	const chosen = new Map<string, Claim>();
	for (const c of semantic) {
		if (c.recipe || c.critical) chosen.set(c.id, c);
	}
	const sections = [...new Set(semantic.map((c) => c.section))].sort();
	for (const section of sections) {
		const pool = semantic
			.filter((c) => c.section === section && !chosen.has(c.id))
			.sort((a, b) => a.id.localeCompare(b.id));
		if (pool.length === 0) continue;
		const h = createHash("sha256")
			.update(`${file.scanned_commit}:${section}`)
			.digest("hex");
		const start = Number.parseInt(h.slice(0, 8), 16) % pool.length;
		for (let k = 0; k < Math.min(perSection, pool.length); k++) {
			const c = pool[(start + k) % pool.length];
			chosen.set(c.id, c);
		}
	}
	return [...chosen.values()].sort((a, b) => a.id.localeCompare(b.id));
}
