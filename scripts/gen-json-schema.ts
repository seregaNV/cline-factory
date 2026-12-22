/** Writes schemas/*.schema.json from the zod contracts (for non-TS consumers). */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
	ClaimsFile,
	EcosystemService,
	EnvIndex,
	Meta,
	RunEvent,
	TaskLog,
} from "../src/contracts";

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "schemas");
mkdirSync(out, { recursive: true });
const all = { meta: Meta, "run-event": RunEvent, claims: ClaimsFile, "env-index": EnvIndex, "ecosystem-service": EcosystemService, task: TaskLog };
for (const [name, schema] of Object.entries(all)) {
	const json = z.toJSONSchema(schema, { unrepresentable: "any", io: "input" });
	writeFileSync(join(out, `${name}.schema.json`), `${JSON.stringify(json, null, "\t")}\n`);
	console.log(`wrote schemas/${name}.schema.json`);
}
