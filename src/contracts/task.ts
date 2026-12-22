/**
 * tasks/<service>/<task_id>/task.json (+ prompt.md, summary.md, details.md)
 *
 * One folder per task. The map is NOT edited by a task (option A): structural
 * changes are recorded in `pending_map_changes`, and the map is refreshed only
 * after the changes reach the base branch (`prod`).
 */
import { z } from "zod";
import {
	CommitHash,
	IsoTime,
	RepoPath,
	SCHEMA_VERSION,
	SafeText,
	ServiceName,
	Sha256,
	Slug,
	Usage,
} from "./common";

export const TaskLog = z.looseObject({
	schema_version: z.literal(SCHEMA_VERSION),
	task_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/),
	service: ServiceName,
	status: z.enum(["running", "done", "failed", "cancelled"]),
	created_at: IsoTime,
	finished_at: IsoTime.optional(),
	/** The base-branch commit the work started from. */
	base: z.looseObject({ branch: z.string().default("prod"), commit: CommitHash }),
	work: z
		.looseObject({
			branch: z.string().max(120).optional(),
			head_commit: CommitHash.optional(),
			worktree: z.string().max(300).optional(),
		})
		.optional(),
	prompt: z.looseObject({
		/** The original prompt text lives in this file, not in task.json. */
		file: z.literal("prompt.md"),
		sha256: Sha256,
		prompt_version: z.string().max(60),
		plugin_version: z.string().max(40),
	}),
	/** Short "what was done" (a few sentences). Full story is in details.md. */
	summary: SafeText(600),
	files: z.looseObject({
		summary: z.literal("summary.md"),
		details: z.literal("details.md"),
	}),
	/** From git diff, filled by a script, not by the agent. */
	changed_files: z.array(RepoPath).optional(),
	pending_map_changes: z.array(
		z.looseObject({
			section: Slug,
			kind: z.enum(["structural", "possible", "none"]),
			files: z.array(RepoPath),
			note: SafeText(300).optional(),
		}),
	),
	map: z.looseObject({
		refresh_required: z.boolean(),
		refreshed_at_commit: CommitHash.optional(),
	}),
	run_ids: z.array(z.string()),
	usage: Usage.optional(),
	links: z
		.looseObject({ jira: z.string().regex(/^[A-Z][A-Z0-9]+-\d+$/).optional() })
		.optional(),
});
export type TaskLog = z.infer<typeof TaskLog>;
