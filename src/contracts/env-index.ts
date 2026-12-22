/**
 * cline-factory/ecosystem/env-index.json
 *
 * Built by a script that runs OUTSIDE the agents. It reads the config service
 * (docker-compose.yml "hostname" directives and SECRETS_DEV.env) and keeps only
 * plain host/port variables. Agents (and the `resolve_env` tool) only ever see
 * this file; the config service itself is closed to them by hooks.
 *
 * Policy:
 *  1. Name must look like an env var: ^[A-Z][A-Z0-9_]*$
 *  2. Denied: names containing _USER or _PASS (this covers _USERNAME, _PASSWORD),
 *     and names starting with USER_ / USERNAME_ / PASS_ / PASSWORD_.
 *  3. Allowed only with suffix _HOSTNAME, _HOST or _PORT. (Deliberately NOT a
 *     "KEY"/"TOKEN" substring rule: KEYDB_HOST is a legitimate host variable.)
 *  4. Value must be a plain host[:port] or a number. Anything else (URLs,
 *     user:pass@host, paths) is skipped and listed by NAME in needs_review.
 */
import { z } from "zod";
import { CommitHash, IsoTime, SCHEMA_VERSION } from "./common";

export const ALLOWED_SUFFIXES = ["_HOSTNAME", "_HOST", "_PORT"] as const;
export const DENIED_SUBSTRINGS = ["_USER", "_PASS"] as const;
export const DENIED_PREFIXES = ["USER_", "USERNAME_", "PASS_", "PASSWORD_"] as const;

export const EnvName = z.string().regex(/^[A-Z][A-Z0-9_]*$/);

export type SkipReason =
	| "invalid-name"
	| "denied-name"
	| "suffix-not-allowed"
	| "empty-value"
	| "not-plain-host";

export type EnvDecision =
	| { ok: true; kind: "hostname" | "host" | "port"; value: string }
	| { ok: false; reason: SkipReason };

const HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(:\d{1,5})?$/;
const PORT_RE = /^\d{1,5}$/;

export function isDeniedEnvName(name: string): boolean {
	return (
		DENIED_SUBSTRINGS.some((s) => name.includes(s)) ||
		DENIED_PREFIXES.some((p) => name.startsWith(p))
	);
}

/** Name-only check (used by resolve_env before touching any data). */
export function isAllowedEnvName(name: string): boolean {
	return (
		EnvName.safeParse(name).success &&
		!isDeniedEnvName(name) &&
		ALLOWED_SUFFIXES.some((s) => name.endsWith(s))
	);
}

const stripQuotes = (v: string): string => {
	const t = v.trim();
	return t.length >= 2 &&
		((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))
		? t.slice(1, -1).trim()
		: t;
};

export function classifyEnvVar(name: string, rawValue: string): EnvDecision {
	if (!EnvName.safeParse(name).success) return { ok: false, reason: "invalid-name" };
	if (isDeniedEnvName(name)) return { ok: false, reason: "denied-name" };
	const suffix = ALLOWED_SUFFIXES.find((s) => name.endsWith(s));
	if (!suffix) return { ok: false, reason: "suffix-not-allowed" };
	const value = stripQuotes(rawValue);
	if (value === "") return { ok: false, reason: "empty-value" };
	if (suffix === "_PORT") {
		return PORT_RE.test(value) && Number(value) <= 65535
			? { ok: true, kind: "port", value }
			: { ok: false, reason: "not-plain-host" };
	}
	return HOST_RE.test(value)
		? { ok: true, kind: suffix === "_HOSTNAME" ? "hostname" : "host", value }
		: { ok: false, reason: "not-plain-host" };
}

export const EnvEntry = z.looseObject({
	kind: z.enum(["hostname", "host", "port"]),
	value: z.string().max(260),
	origin: z.enum(["compose-hostname", "secrets-env"]),
	/** docker-compose service key the hostname was taken from, if any. */
	compose_service: z.string().max(100).optional(),
});

export const EnvIndex = z
	.looseObject({
		schema_version: z.literal(SCHEMA_VERSION),
		generated_at: IsoTime,
		source: z.looseObject({
			configs_commit: CommitHash.optional(),
			/** File base names only, never full paths. */
			files: z.array(z.string().max(100)),
		}),
		policy: z.looseObject({
			allowed_suffixes: z.array(z.string()),
			denied_substrings: z.array(z.string()),
		}),
		entries: z.record(EnvName, EnvEntry),
		/** Counts per skip reason; values of skipped variables are never stored. */
		skipped: z.record(z.string(), z.number().int().nonnegative()),
		/** Allowed-looking names whose value was not a plain host: a human decides. */
		needs_review: z.array(
			z.looseObject({ name: EnvName, reason: z.string().max(60) }),
		),
	})
	.superRefine((idx, ctx) => {
		for (const name of Object.keys(idx.entries)) {
			if (!isAllowedEnvName(name)) {
				ctx.addIssue({
					code: "custom",
					path: ["entries", name],
					message: `"${name}" violates the env name policy`,
				});
			}
		}
	});
export type EnvIndex = z.infer<typeof EnvIndex>;

export type ResolveResult =
	| { ok: true; name: string; kind: string; value: string }
	| { ok: false; name: string; reason: "denied-by-policy" | "unknown" };

/** What the `resolve_env` tool does: policy check on the NAME, then lookup in the index only. */
export function resolveEnv(index: EnvIndex, name: string): ResolveResult {
	if (!isAllowedEnvName(name)) return { ok: false, name, reason: "denied-by-policy" };
	const e = index.entries[name];
	return e
		? { ok: true, name, kind: e.kind, value: e.value }
		: { ok: false, name, reason: "unknown" };
}
