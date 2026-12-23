/**
 * Edits to a file that reaches functions in other files. A run keeps the
 * summary of a reached function when nothing it was read from has changed,
 * so each edit here changes that summary, or whether there is one, from
 * outside the function's own file.
 *
 * The functions are in exported objects, because an exported function that
 * a pack can read something in belongs to its own file, and that file's
 * results are kept another way.
 */

import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type BothWays,
  type Change,
  type Direction,
  type Files,
  projectFor,
  removeProjects,
  runBothWays,
  runIn,
  writeInto,
} from "./__fixtures__/partialRuns.js";

/** `need` reads the variable its caller asks for. */
const SETTINGS = `export const settings = {
  need(name: string) {
    return process.env[name];
  },
};
`;

const RETRIES = `export const retries = {
  retry(run: any) {
    return run("again");
  },
};
`;

/**
 * Its summary lists what `callee` can throw, however far down that comes
 * from. It returns nothing, since following a returned value would make it
 * depend on every file on the way.
 */
const throwingAgain = (
  name: string,
  callee: string,
): string => `import { ${callee} } from "./${callee}";
export const ${name} = {
  run(id: string) {
    try {
      ${callee}.run(id);
    } catch (err) {
      throw err;
    }
  },
};
`;

const checking = (lines: string): string =>
  `export const check = {\n  run(id: string) {\n    ${lines}\n  },\n};\n`;

/** One route that runs `lines`. */
const route = (
  imported: string,
  lines: string,
): string => `import { Router } from "express";
import { ${imported} } from "./${imported}";
export const orders = Router();
orders.get("/orders/:id", (req, res) => {
  ${lines}
  res.status(200).json({ id: req.params.id });
});
`;

const NEEDS_SIZE = 'settings.need("SIZE");';

interface ReachedEdit extends Change {
  readonly name: string;
}

const EDITS: readonly ReachedEdit[] = [
  {
    name: "a line is added beside the call",
    files: { "src/settings.ts": SETTINGS },
    before: { "src/orders.ts": route("settings", NEEDS_SIZE) },
    after: { "src/orders.ts": route("settings", `req;\n  ${NEEDS_SIZE}`) },
  },
  {
    name: "the caller passes something else",
    files: { "src/settings.ts": SETTINGS },
    before: { "src/orders.ts": route("settings", NEEDS_SIZE) },
    after: { "src/orders.ts": route("settings", 'settings.need("LIMIT");') },
  },
  {
    name: "a function between the route and the call passes something else",
    files: {
      "src/settings.ts": SETTINGS,
      "src/sizes.ts":
        'import { settings } from "./settings";\nimport { NAME } from "./names";\nexport const sizes = { size: () => settings.need(NAME) };\n',
      "src/orders.ts": route("sizes", "sizes.size();"),
    },
    before: { "src/names.ts": 'export const NAME = "SIZE";\n' },
    after: { "src/names.ts": 'export const NAME = "LIMIT";\n' },
  },
  {
    name: "a file that never reached the function calls it, and the route is edited too",
    files: { "src/settings.ts": SETTINGS },
    before: {
      "src/orders.ts": route("settings", NEEDS_SIZE),
      "src/bikes.ts": "export {};\n",
    },
    after: {
      "src/orders.ts": route("settings", `${NEEDS_SIZE}\n  req;`),
      "src/bikes.ts":
        'import { settings } from "./settings";\nsettings.need("BIKES");\n',
    },
  },
  {
    name: "the last call goes away",
    files: { "src/settings.ts": SETTINGS },
    before: { "src/orders.ts": route("settings", NEEDS_SIZE) },
    after: { "src/orders.ts": route("settings", "settings;") },
  },
  {
    name: "the only call that passes it a function goes away",
    files: { "src/retries.ts": RETRIES },
    before: {
      "src/orders.ts": route("retries", "retries.retry((id: string) => id);"),
    },
    after: {
      "src/orders.ts": route("retries", "retries.retry(req.query.run);"),
    },
  },
  {
    name: "a function without a name of its own is called by another name",
    files: {
      "src/ways.ts":
        "const all = [() => process.env.SIZE];\nexport const ways = { size: all[0], limit: all[0] };\n",
    },
    before: { "src/orders.ts": route("ways", "ways.size();") },
    after: { "src/orders.ts": route("ways", "ways.limit();") },
  },
  {
    name: "a function three calls further down stops throwing",
    files: {
      "src/orders.ts": route("guarded", "guarded.run(req.params.id);"),
      "src/guarded.ts": throwingAgain("guarded", "find"),
      "src/find.ts": throwingAgain("find", "read"),
      "src/read.ts": throwingAgain("read", "check"),
    },
    before: {
      "src/check.ts": checking(
        'if (id === "") {\n      throw new RangeError("no id");\n    }',
      ),
    },
    after: { "src/check.ts": checking("id;") },
  },
  {
    name: "what it returns stops being the exit code",
    files: {
      "src/codes.ts": `export const codes = {
  run(id: string) {
    return id === "" ? 1 : 0;
  },
};
`,
    },
    before: {
      "src/orders.ts": route("codes", 'process.exit(codes.run("a"));'),
    },
    after: {
      "src/orders.ts": route("codes", 'codes.run("a");'),
    },
  },
  {
    name: "a method it runs is overridden in the edited file",
    files: {
      "src/Depot.ts": `export class Depot {
  load(id: string) {
    return this.find(id);
  }
  find(id: string): unknown {
    return { id };
  }
}
class Unused extends Depot {}
`,
    },
    before: {
      "src/orders.ts": `${route("Depot", "new Bikes().load(req.params.id);")}class Bikes extends Depot {}\n`,
    },
    after: {
      "src/orders.ts": `${route("Depot", "new Bikes().load(req.params.id);")}class Bikes extends Depot {
  find(id: string): unknown {
    throw new RangeError(id);
  }
}
`,
    },
  },
];

afterAll(removeProjects);

describe.each(EDITS.map((edit) => [edit.name, edit] as const))(
  "%s",
  (_name, edit) => {
    let empty: BothWays["empty"];
    let reused: BothWays["reused"];

    beforeAll(async () => {
      ({ empty, reused } = await runBothWays(edit));
    });

    it("changes what an empty cache gives", () => {
      expect(empty.after.text).not.toBe(empty.before.text);
    });

    it.each<{ direction: Direction; same: "after" | "before" }>([
      { direction: "made", same: "after" },
      { direction: "undone", same: "before" },
    ])(
      "gives the same summaries as an empty cache when $direction",
      ({ direction, same }) => {
        expect(reused[direction].cache).toBe("partial");
        expect(reused[direction].text).toBe(empty[same].text);
      },
    );
  },
);

it("says the same when the only file that reaches a function is edited three times", async () => {
  const versions = ["req;", "res;", "req;\n  res;"].map(
    (line): Files => ({
      "src/orders.ts": route("settings", `${NEEDS_SIZE}\n  ${line}`),
    }),
  );
  const root = projectFor({
    files: { "src/settings.ts": SETTINGS },
    before: { "src/orders.ts": route("settings", NEEDS_SIZE) },
    after: {},
  });
  await runIn(root, "cache");
  for (const [at, version] of versions.entries()) {
    writeInto(path.join(root, "shop"), version);
    const reused = await runIn(root, "cache");
    const empty = await runIn(root, `empty-${at}`);
    expect(reused.cache).toBe("partial");
    expect(reused.text).toBe(empty.text);
  }
});
