import { expect, it } from "vitest";

import { formatConditions } from "@suss/behavioral-ir";
import { Database } from "@suss/datalog";

import { parseRuby } from "../parser.js";
import { RunFacts } from "../project.js";
import { stdlibReads } from "./dispatch.js";

/** Each variable that a file reads as it loads, with the conditions of the read. */
async function conditionsIn(source: string): Promise<Record<string, string>> {
  const db = new Database();
  const { rootNode: root } = await parseRuby(source);
  const run = new RunFacts(db, []);
  run.addFile("config.rb", root);
  run.finish();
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

it("writes the conditions of a read that runs as the file loads", async () => {
  const found = await conditionsIn(`
HOST = ENV["HOST"]
if ENV["KIND"] == "s3"
  BUCKET = ENV["BUCKET"]
elsif ENV["PLACE"].present?
  FOLDER = ENV["FOLDER"]
end
REGION = ENV["KIND"] ? ENV["REGION"] : nil
`);
  expect(found).toMatchObject({
    HOST: "",
    BUCKET: 'ENV.KIND === "s3"',
    FOLDER: '!(ENV.KIND === "s3") && ENV.PLACE',
    REGION: "ENV.KIND",
  });
});

it("finds the variable that a case compares", async () => {
  const found = await conditionsIn(`
case ENV["KIND"]
when "s3"
  BUCKET = ENV["BUCKET"]
end
`);
  expect(found.BUCKET).toBe('ENV.KIND === "s3"');
});

it("doesn't take a read with a fallback for the variable", async () => {
  const found = await conditionsIn(`
BUCKET = ENV["BUCKET"] if ENV.fetch("KIND", "s3") == "s3"
`);
  expect(found.BUCKET).not.toContain("ENV.KIND");
});
