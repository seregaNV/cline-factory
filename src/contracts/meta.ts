/**
 * ai_docs/meta.json: the machine-readable state of one scanned service.
 * Lives in the service repo (committed together with the map).
 *
 * Scan rules: only the base branch (default `prod`), only committed state
 * (scan runs in a `git worktree`, never in the developer's working tree).
 */
import { z } from "zod";
import {
	CommitHash,
	IsoTime,
	RepoGlob,
	RepoPath,
	SCHEMA_VERSION,
	ServiceName,
	ServiceType,
	Sha256,
	Slug,
} from "./common";

/** Stage ids are dotted slugs, e.g. "preflight", "scan.A", "link", "verify.det". */
export const StageId = z
	.string()
	.regex(/^[a-z][a-z0-9]*(\.[A-Za-z0-9_-]+)*$/, "expected a dotted stage id");

export const StepState = z.looseObject({
	status: z.enum(["pending", "running", "done", "failed", "skipped"]),
	started_at: IsoTime.optional(),
	finished_at: IsoTime.optional(),
	run_id: z.string().optional(),
	output_files: z.array(RepoPath).optional(),
});
export type StepState = z.infer<typeof StepState>;

/**
 * One section of PROJECT_MAP.md and the files it was derived from.
 * `depends_on` is what makes cheap refresh possible: a section is stale when a
 * changed file matches one of its globs.
 */
export const SectionState = z.looseObject({
	id: Slug,
	title: z.string().max(200),
	file: RepoPath,
	anchor: z.string().max(100).optional(),
	depends_on: z.array(RepoGlob).min(1),
	/** sha256 over the git blob ids of all files matched by depends_on at scan time. */
	depends_digest: Sha256.optional(),
	verified_at_commit: CommitHash.optional(),
	status: z.enum(["fresh", "stale", "unknown"]).default("fresh"),
	stale_files: z.array(RepoPath).optional(),
});
export type SectionState = z.infer<typeof SectionState>;

export const Verification = z.looseObject({
	at: IsoTime,
	run_id: z.string(),
	deterministic: z.looseObject({
		total: z.number().int().nonnegative(),
		passed: z.number().int().nonnegative(),
		failed: z.number().int().nonnegative(),
	}),
	semantic: z.looseObject({
		sampled: z.number().int().nonnegative(),
		confirmed: z.number().int().nonnegative(),
		corrected: z.number().int().nonnegative(),
	}),
});

export const HistoryEntry = z.looseObject({
	at: IsoTime,
	kind: z.enum(["scan", "refresh", "verify"]),
	commit: CommitHash,
	run_id: z.string(),
	sections: z.array(Slug).optional(),
});

export const Meta = z.looseObject({
	schema_version: z.literal(SCHEMA_VERSION),
	service: z.looseObject({
		name: ServiceName,
		type: ServiceType,
		/** For multideploy services: which instance kinds exist. */
		instances: z.array(z.string().max(40)).optional(),
		/** Env var that carries this service's hostname for others, e.g. BILLING_SERVICE_HOSTNAME. */
		hostname_env: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
	}),
	scan: z.looseObject({
		base_branch: z.string().default("prod"),
		/** Commit that was scanned (always a commit on the base branch). */
		scanned_commit: CommitHash,
		scanned_at: IsoTime,
		mode: z.literal("full"),
		/** `<semver>+<sha8 of prompts dir>`, so the exact prompt set is reproducible. */
		prompt_version: z.string().max(60),
		plugin_version: z.string().max(40),
		model: z.looseObject({
			provider_id: z.string(),
			model_id: z.string(),
		}),
		run_id: z.string(),
	}),
	steps: z.record(StageId, StepState),
	sections: z.array(SectionState),
	artifacts: z.looseObject({
		nav: RepoPath,
		project_map: RepoPath,
		claims: RepoPath,
		/** Developer-only Ukrainian copy; agents must never rely on it. */
		ua_dir: RepoPath.optional(),
	}),
	verification: Verification.optional(),
	open_questions: z.number().int().nonnegative(),
	history: z.array(HistoryEntry).max(50),
});
export type Meta = z.infer<typeof Meta>;
