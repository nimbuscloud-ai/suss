/**
 * generate-schema.mjs
 *
 * Regenerates schema/behavioral-summary.schema.json from the zod schemas
 * in src/schemas.ts, and schema/unread-note.schema.json from the note a
 * read leaves beside its summaries. Run as `npm run schema:generate` (and
 * as part of `npm run build` via the postbuild hook). The committed JSON
 * Schemas are the published, language-agnostic export, non-TS tools
 * (Python, Go, other languages) can read summaries by validating against
 * them without installing zod.
 */

import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { UnreadNoteSchema } from "../dist/index.js";
import { BehavioralSummaryArraySchema } from "../dist/schemas.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

function writeSchema(file, schema, header) {
  const outPath = resolve(__dirname, "../schema", file);
  const wrapped = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `https://suss.dev/schemas/${file}`,
    ...header,
    ...z.toJSONSchema(schema, { target: "draft-2020-12" }),
  };
  writeFileSync(outPath, `${JSON.stringify(wrapped, null, 2)}\n`, "utf8");
  console.log(`wrote ${outPath}`);
}

writeSchema("behavioral-summary.schema.json", BehavioralSummaryArraySchema, {
  title: "BehavioralSummaryArray",
  description:
    "Array of behavioral summaries, see https://github.com/nimbuscloud-ai/suss/blob/main/docs/reference/summary-format.md",
});

writeSchema("unread-note.schema.json", UnreadNoteSchema, {
  title: "UnreadNote",
  description:
    "What one read of a project could not read, written beside its summaries as <name>.incomplete.json, see https://github.com/nimbuscloud-ai/suss/blob/main/docs/reference/cli/check.md",
});
