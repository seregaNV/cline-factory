/** Validates every example file against its schema. Run: npm run contracts:validate */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import {
	ClaimsFile,
	EcosystemService,
	EnvIndex,
	Meta,
	TaskLog,
	parseEventLog,
} from "../src/contracts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "examples");
const read = (f: string) => readFileSync(join(root, f), "utf8");

const checks: Array<[string, () => unknown]> = [
	["meta.example.json", () => Meta.parse(JSON.parse(read("meta.example.json")))],
	["events.example.jsonl", () => parseEventLog(read("events.example.jsonl"))],
	["claims.example.json", () => ClaimsFile.parse(JSON.parse(read("claims.example.json")))],
	["env-index.example.json", () => EnvIndex.parse(JSON.parse(read("env-index.example.json")))],
	[
		"ecosystem-service.example.yaml",
		() => EcosystemService.parse(parseYaml(read("ecosystem-service.example.yaml"))),
	],
	["task.example.json", () => TaskLog.parse(JSON.parse(read("task.example.json")))],
];

let failed = 0;
for (const [name, fn] of checks) {
	try {
		fn();
		console.log(`ok    ${name}`);
	} catch (e) {
		failed++;
		console.error(`FAIL  ${name}\n${e instanceof Error ? e.message : String(e)}`);
	}
}
process.exit(failed ? 1 : 0);
