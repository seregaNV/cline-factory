/**
 * cline-factory/ecosystem/services/<name>.yaml: one file per service.
 *
 * Why one file per service: scans of different services never edit the same
 * file, so there are no merge conflicts. INDEX.md and the reverse indexes
 * (who consumes queue X, who uses index Y, which env var is service Z) are
 * GENERATED from these files by a script, never edited by hand.
 *
 * Every link needs evidence (file + line in the scanned repo). A link the
 * scanner could not resolve goes to `unresolved` and waits for a human
 * decision ("added" / "skipped").
 */
import { z } from "zod";
import {
	CommitHash,
	Evidence,
	IsoTime,
	RepoPath,
	SCHEMA_VERSION,
	SafeText,
	ServiceName,
	ServiceType,
	Slug,
} from "./common";
import { EnvName } from "./env-index";

export const Resolution = z.enum(["confirmed", "assumed", "unresolved"]);

const Evidenced = {
	resolution: Resolution,
	evidence: z.array(Evidence).min(1),
	note: SafeText(300).optional(),
};

/** Service-to-service call over the network. */
export const ServiceLink = z.looseObject({
	target: ServiceName,
	via: z.enum(["rest", "sdui", "grpc", "other"]),
	/** e.g. PRICES_HOSTNAME; value comes from env-index, never from the agent. */
	env_var: EnvName.optional(),
	hostname: z.string().max(260).optional(),
	...Evidenced,
});

/** Queue endpoint; publisher and consumer are matched by queue name. */
export const QueueLink = z.looseObject({
	name: z.string().min(1).max(200),
	role: z.enum(["publisher", "consumer"]),
	exchange: z.string().max(200).optional(),
	routing_key: z.string().max(200).optional(),
	env_var: EnvName.optional(),
	...Evidenced,
});

export const StoreLink = z.looseObject({
	kind: z.enum([
		"sql",
		"mongo",
		"elasticsearch",
		"redis",
		"keydb",
		"memcached",
		"other",
	]),
	env_var: EnvName.optional(),
	/** Database, collection, index or keyspace name. */
	logical_name: z.string().max(200).optional(),
	access: z.enum(["read", "write", "readwrite", "unknown"]),
	...Evidenced,
});

export const ContractRef = z.looseObject({
	id: Slug,
	kind: z.enum(["rest", "queue-message", "sdui", "event"]),
	direction: z.enum(["provides", "consumes"]),
	/** Pointer into the service's own ai_docs, e.g. "ai_docs/PROJECT_MAP.md#rest-api". */
	ref: z.string().max(300),
	summary: SafeText(300).optional(),
});

export const Unresolved = z.looseObject({
	id: Slug,
	kind: z.enum(["env_var", "link", "queue", "store"]),
	what: SafeText(200),
	evidence: z.array(Evidence).min(1),
	decision: z.enum(["pending", "added", "skipped"]),
	decided_at: IsoTime.optional(),
});

export const EcosystemService = z.looseObject({
	schema_version: z.literal(SCHEMA_VERSION),
	name: ServiceName,
	type: ServiceType,
	/** Folder name under SERVICES_ROOT (configured in the plugin, never an absolute path). */
	repo_dir: z.string().max(100),
	summary: SafeText(400),
	hostname_env: z
		.looseObject({ name: EnvName, value: z.string().max(260).optional() })
		.optional(),
	instances: z
		.array(z.looseObject({ kind: z.string().max(40), entry: z.string().max(200).optional() }))
		.optional(),
	/** Pointer to the compact per-service summary in the service repo. */
	nav: z.looseObject({ path: RepoPath, anchor: z.string().max(100).optional() }),
	scanned: z.looseObject({
		commit: CommitHash,
		at: IsoTime,
		prompt_version: z.string().max(60),
	}),
	depends_on: z.array(ServiceLink),
	queues: z.array(QueueLink),
	stores: z.array(StoreLink),
	contracts: z.array(ContractRef),
	unresolved: z.array(Unresolved),
});
export type EcosystemService = z.infer<typeof EcosystemService>;
