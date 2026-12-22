import assert from "node:assert/strict";
import { test } from "node:test";
import {
	ClaimsFile,
	Evidence,
	RunEvent,
	classifyEnvVar,
	isAllowedEnvName,
	resolveEnv,
	selectSemanticClaims,
	sumRunUsage,
	usageFromSdk,
	type EnvIndex,
} from "../src/contracts";

const base = {
	v: 1,
	ts: "2026-12-21T10:00:00+02:00",
	seq: 0,
	run_id: "run_test_1",
	span_id: "s1",
};

test("env policy: allowed hosts, KEYDB_HOST is fine", () => {
	for (const n of ["BILLING_SERVICE_HOSTNAME", "PRICES_HOSTNAME", "KEYDB_HOST", "MONGO_PORT"]) {
		assert.equal(isAllowedEnvName(n), true, n);
	}
});

test("env policy: credentials and unknown suffixes are denied", () => {
	for (const n of ["DB_PASSWORD", "DB_PASS", "DB_USER", "DB_USERNAME", "REDIS_USER_HOST", "PASSWORD_HOST", "API_TOKEN", "lower_host"]) {
		assert.equal(isAllowedEnvName(n), false, n);
	}
	assert.deepEqual(classifyEnvVar("DB_PASSWORD", "x"), { ok: false, reason: "denied-name" });
	assert.deepEqual(classifyEnvVar("API_TOKEN", "x"), { ok: false, reason: "suffix-not-allowed" });
});

test("env policy: values must be plain host or port", () => {
	assert.deepEqual(classifyEnvVar("PRICES_HOSTNAME", '"bu-prices"'), { ok: true, kind: "hostname", value: "bu-prices" });
	assert.deepEqual(classifyEnvVar("KEYDB_HOST", "keydb-main:6379"), { ok: true, kind: "host", value: "keydb-main:6379" });
	assert.deepEqual(classifyEnvVar("KEYDB_PORT", "6379"), { ok: true, kind: "port", value: "6379" });
	for (const v of ["mongodb://u:p@h/db", "user:pass@host", "http://h", "host/path", "h h"]) {
		assert.deepEqual(classifyEnvVar("LEGACY_DB_HOST", v), { ok: false, reason: "not-plain-host" }, v);
	}
	assert.deepEqual(classifyEnvVar("X_PORT", "70000"), { ok: false, reason: "not-plain-host" });
});

test("resolveEnv answers only from the index and re-checks the name", () => {
	const idx = { entries: { PRICES_HOSTNAME: { kind: "hostname", value: "bu-prices", origin: "compose-hostname" } } } as unknown as EnvIndex;
	assert.equal(resolveEnv(idx, "PRICES_HOSTNAME").ok, true);
	assert.deepEqual(resolveEnv(idx, "DB_PASSWORD"), { ok: false, name: "DB_PASSWORD", reason: "denied-by-policy" });
	assert.deepEqual(resolveEnv(idx, "OTHER_HOST"), { ok: false, name: "OTHER_HOST", reason: "unknown" });
});

test("paths: absolute and traversal are rejected", () => {
	for (const p of ["/etc/passwd", "../x", "a/../../b", "a\\b"]) {
		assert.equal(Evidence.safeParse({ path: p }).success, false, p);
	}
	assert.equal(Evidence.safeParse({ path: "app/routes/index.js", line: 3 }).success, true);
});

test("usage: SDK camelCase maps to snake_case and sums per model.call", () => {
	const u = usageFromSdk({ inputTokens: 11291, outputTokens: 86, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokenCount: 14, totalCost: 0 });
	assert.deepEqual(u, { input_tokens: 11291, output_tokens: 86, reasoning_tokens: 14, cache_read_tokens: 0, cache_write_tokens: 0, total_cost: 0 });
	assert.equal(usageFromSdk({ inputTokens: "x" }), undefined);
	const events = [
		RunEvent.parse({ ...base, type: "model.call", iteration: 1, usage: u }),
		RunEvent.parse({ ...base, seq: 1, span_id: "s2", type: "model.call", iteration: 2, usage: u }),
		RunEvent.parse({ ...base, seq: 2, span_id: "s3", type: "agent.end", status: "ok", usage: { input_tokens: 999999, output_tokens: 1 } }),
	];
	assert.equal(sumRunUsage(events).input_tokens, 22582);
});

test("events: bad status rejected, x.* extension accepted, unknown type rejected", () => {
	assert.equal(RunEvent.safeParse({ ...base, type: "tool.call", tool: "t", status: "weird" }).success, false);
	assert.equal(RunEvent.safeParse({ ...base, type: "x.sdui.template_scanned", attrs: { n: 1 } }).success, true);
	assert.equal(RunEvent.safeParse({ ...base, type: "mystery" }).success, false);
	assert.equal(RunEvent.safeParse({ ...base, type: "agent.start" }).success, false);
});

test("events: credential-looking text is refused in free-text fields", () => {
	assert.equal(RunEvent.safeParse({ ...base, type: "note", message: "connect to mongodb://u:secret@host/db" }).success, false);
	assert.equal(RunEvent.safeParse({ ...base, type: "note", message: "DB_PASSWORD=hunter2" }).success, false);
	assert.equal(RunEvent.safeParse({ ...base, type: "note", message: "scan finished" }).success, true);
});

const claims = (commit: string) =>
	ClaimsFile.parse({
		schema_version: 1,
		service: "billing",
		scanned_commit: commit,
		claims: [
			..."abcdef".split("").map((c, i) => ({ id: `srv-${c}`, section: i < 3 ? "server" : "worker", kind: "semantic", text: `claim ${c} text`, evidence: [{ path: `f${c}.js` }] })),
			{ id: "rec-1", section: "recipes", kind: "semantic", recipe: true, text: "recipe claim text", evidence: [{ path: "r.js" }] },
		],
	});

test("claims: selection is deterministic, includes recipes, one per section", () => {
	const a = selectSemanticClaims(claims("3f9c2ab"));
	const b = selectSemanticClaims(claims("3f9c2ab"));
	assert.deepEqual(a.map((c) => c.id), b.map((c) => c.id));
	assert.ok(a.some((c) => c.id === "rec-1"));
	assert.equal(a.filter((c) => c.section === "server").length, 1);
	assert.equal(a.filter((c) => c.section === "worker").length, 1);
	const other = selectSemanticClaims(claims("deadbee")).map((c) => c.id).join();
	assert.equal(typeof other, "string");
});

test("claims: duplicate ids are rejected", () => {
	const r = ClaimsFile.safeParse({
		schema_version: 1,
		service: "billing",
		scanned_commit: "3f9c2ab",
		claims: [
			{ id: "x", section: "s", kind: "semantic", text: "claim text", evidence: [{ path: "a.js" }] },
			{ id: "x", section: "s", kind: "semantic", text: "claim text", evidence: [{ path: "a.js" }] },
		],
	});
	assert.equal(r.success, false);
});
