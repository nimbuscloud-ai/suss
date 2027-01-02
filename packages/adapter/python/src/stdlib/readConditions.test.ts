import path from "node:path";

import { expect, it } from "vitest";

import { formatConditions } from "@suss/behavioral-ir";

import { parsePython } from "../parser.js";
import { factsForFile } from "../project.js";
import { bindModule } from "../scope.js";
import { stdlibReads } from "./dispatch.js";

/** Each variable that a module reads as it loads, with the conditions of the read. */
async function conditionsIn(source: string): Promise<Record<string, string>> {
  const { rootNode: root } = await parsePython(source);
  const file = path.resolve("settings.py");
  const db = factsForFile({ file, root, module: bindModule(root), packs: [] });
  return Object.fromEntries(
    stdlibReads(root, db).flatMap(({ effect }) =>
      effect.type === "interaction" &&
      effect.interaction.class === "config-read"
        ? [
            [
              effect.interaction.name ?? "",
              formatConditions(effect.preconditions ?? []),
            ],
          ]
        : [],
    ),
  );
}

it("writes the conditions of a read that runs as the module loads", async () => {
  const found = await conditionsIn(`import os

HOST = os.environ["HOST"]
if os.environ.get("KIND") == "s3":
    BUCKET = os.environ["BUCKET"]
elif HOST:
    FOLDER = os.environ["FOLDER"]
REGION = os.environ["REGION"] if os.getenv("KIND") else None
KEY = os.getenv("KIND") and os.environ["KEY"]
`);
  expect(found).toMatchObject({
    HOST: "",
    BUCKET: 'os.environ.KIND === "s3"',
    FOLDER: '!(os.environ.KIND === "s3") && os.environ.HOST',
    REGION: "os.environ.KIND",
    KEY: "os.environ.KIND",
  });
});

it("doesn't take a read with a fallback for the variable", async () => {
  const found = await conditionsIn(`import os

if os.environ.get("KIND", "s3") == "s3":
    BUCKET = os.environ["BUCKET"]
`);
  expect(found.BUCKET).toBe('os.environ.get("KIND", "s3") === "s3"');
});

it("finds the variable behind the name that a match compares", async () => {
  const found = await conditionsIn(`import os

kind = os.environ.get("KIND")
match kind:
    case "s3":
        BUCKET = os.environ["BUCKET"]
`);
  expect(found.BUCKET).toBe('os.environ.KIND === "s3"');
});
