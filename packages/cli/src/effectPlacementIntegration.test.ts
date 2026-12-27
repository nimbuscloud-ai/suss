/**
 * Which effects each path of a route lists, and where each effect is
 * written, through the extract a user runs, in each language suss reads.
 *
 * The three fixtures write the same routes. Each route reads a row, then
 * leaves early on a guard, inside a loop of writes, or inside a try whose
 * cleanup writes an audit row. A path lists only the effects that can run
 * before it ends, and every effect says which lines it was written on.
 * The lock routes test one name twice, with a write in between or without,
 * and two of them write in the arms of a `switch`.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { extract } from "./extract.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";

const fixtures = path.resolve(__dirname, "../../../fixtures");

let out: string;

beforeEach(() => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), "suss-effect-placement-"));
});

afterEach(() => {
  fs.rmSync(out, { recursive: true, force: true });
});

async function summariesOf(
  fixture: string,
  options: { lang?: "python" | "ruby"; frameworks: string[] },
): Promise<BehavioralSummary[]> {
  const dir = path.join(fixtures, fixture);
  return await extract({
    dir,
    ...(options.lang === undefined ? {} : { lang: options.lang }),
    frameworks: options.frameworks.map((spec) =>
      spec.replace("=", `=${dir}${path.sep}`),
    ),
    output: path.join(out, "summaries.json"),
    noCache: true,
    quiet: true,
  });
}

const typescript = () =>
  summariesOf("effect-placement", { frameworks: ["express", "aws-dynamodb"] });

const python = () =>
  summariesOf("effect-placement-python", {
    lang: "python",
    frameworks: ["fastapi", "sqlmodel=suss.sqlmodel.json"],
  });

const ruby = () =>
  summariesOf("effect-placement-ruby", {
    lang: "ruby",
    frameworks: [
      "rails=suss.rails.json",
      "activerecord=suss.activerecord.json",
    ],
  });

/** The storage work one path of a unit lists, as `kind container@line`. */
const storageOn = (
  summaries: readonly BehavioralSummary[],
  unit: string,
  status: number,
): string[] =>
  storageIn(
    summaries.find((summary) => summary.identity.name === unit),
    status,
  );

/** The same for the unit that serves a route. */
const storageOnRoute = (
  summaries: readonly BehavioralSummary[],
  route: string,
  status: number,
): string[] =>
  storageIn(
    summaries.find((summary) => {
      const semantics = summary.identity.boundaryBinding?.semantics;
      return semantics?.name === "rest" && semantics.path === route;
    }),
    status,
  );

function storageIn(
  summary: BehavioralSummary | undefined,
  status: number,
): string[] {
  const transition = summary?.transitions.find(
    (one) =>
      one.output.type === "response" &&
      one.output.statusCode?.type === "literal" &&
      one.output.statusCode.value === status,
  );
  if (transition === undefined) {
    throw new Error(`${summary?.identity.name} has no ${status} path`);
  }
  return transition.effects.flatMap((effect) => {
    if (
      effect.type !== "interaction" ||
      effect.interaction.class !== "storage-access"
    ) {
      return [];
    }
    const semantics = effect.binding.semantics;
    const container =
      semantics.name === "storage" ? (semantics.container ?? "?") : "?";
    return [
      `${effect.interaction.kind} ${container}@${effect.location?.start}`,
    ];
  });
}

function everyEffect(summaries: readonly BehavioralSummary[]): Effect[] {
  return summaries.flatMap((summary) =>
    summary.transitions.flatMap((transition) => transition.effects),
  );
}

describe.each([
  { language: "TypeScript", read: typescript, lines: [31, 48, 61] },
  { language: "Python", read: python, lines: [40, 54, 64] },
  { language: "Ruby", read: ruby, lines: [10, 20, 28] },
])("$language: a route that tests one name twice", ({ read, lines }) => {
  it("lists the write when the name may have another value by then", async () => {
    const summaries = await read();
    const written = ["local", "captured", "field"].map((which) =>
      storageOnRoute(summaries, `/locks/${which}`, 201),
    );

    expect(written).toEqual(
      lines.map((line) => [expect.stringMatching(`^write \\w+@${line}$`)]),
    );
  });

  it("leaves the write off when the name has the value that the route left on", async () => {
    expect(storageOnRoute(await read(), "/locks/kept", 201)).toEqual([]);
  });
});

describe.each([
  {
    language: "TypeScript",
    read: typescript,
    arms: [90, 95],
    rounds: [105, 110],
  },
  { language: "Python", read: python, arms: [82, 85], rounds: [95, 97] },
  { language: "Ruby", read: ruby, arms: [44, 47], rounds: [58, 60] },
])("$language: a route that writes in two arms", ({ read, arms, rounds }) => {
  const writesOn = (lines: readonly number[]): unknown[] =>
    lines.map((line) => expect.stringMatching(`^write \\w+@${line}$`));

  it("lists only the write of the arm that the path goes through", async () => {
    const summaries = await read();
    const written = [201, 202, 400].map((status) =>
      storageOnRoute(summaries, "/locks/arms", status),
    );

    expect(written).toEqual([...arms.map((line) => writesOn([line])), []]);
  });

  it("lists both writes after a loop, since each round may enter another arm", async () => {
    expect(storageOnRoute(await read(), "/locks/rounds", 201)).toEqual(
      writesOn(rounds),
    );
  });
});

describe("TypeScript: an Express route over DynamoDB", () => {
  it("leaves the write off the paths that respond before it", async () => {
    const summaries = await typescript();

    expect(storageOn(summaries, "put", 404)).toEqual(["read items@17"]);
    expect(storageOn(summaries, "put", 403)).toEqual(["read items@17"]);
    expect(storageOn(summaries, "put", 200)).toEqual([
      "read items@17",
      "write items@26",
    ]);
  });

  it("keeps a write an earlier pass of the loop made, and drops the one after the loop", async () => {
    const summaries = await typescript();

    expect(storageOnRoute(summaries, "/items", 400)).toEqual([
      "write items@40",
    ]);
  });

  it("lists a read in a case's label on every path that got as far as that label", async () => {
    const summaries = await typescript();
    const listed = [202, 409, 201, 400].map((status) =>
      storageOnRoute(summaries, "/locks/labels", status),
    );

    const read = ["read locks@124"];
    expect(listed).toEqual([[], read, read, read]);
  });

  it("keeps cleanup on a path that left the try, and off one that left before it", async () => {
    const summaries = await typescript();

    expect(storageOn(summaries, "delete", 400)).toEqual([]);
    expect(storageOn(summaries, "delete", 404)).toEqual([
      "read items@55",
      "write audit@66",
    ]);
  });

  it("says which lines each effect was written on", async () => {
    const summaries = await typescript();
    const write = everyEffect(summaries).find(
      (effect) =>
        effect.type === "interaction" &&
        effect.interaction.class === "storage-access" &&
        effect.interaction.kind === "write" &&
        effect.location?.start === 26,
    );

    expect(write?.location).toEqual({ start: 26, end: 31 });
    expect(everyEffect(summaries).filter((one) => !one.location)).toEqual([]);
  });
});

describe("Python: a FastAPI route over SQLModel", () => {
  it("leaves the add and the commit off the paths that raise before them", async () => {
    const summaries = await python();

    expect(storageOn(summaries, "update_item", 404)).toEqual(["read item@30"]);
    expect(storageOn(summaries, "update_item", 403)).toEqual(["read item@30"]);
    expect(storageOn(summaries, "update_item", 200)).toEqual([
      "read item@30",
      "write item@36",
      "write ?@37",
    ]);
  });

  it("keeps an add an earlier pass of the loop made, and drops the ones after the loop", async () => {
    const summaries = await python();

    expect(storageOn(summaries, "create_items", 400)).toEqual([
      "write item@46",
    ]);
  });

  it("keeps cleanup on a path that left the try, and off one that left before it", async () => {
    const summaries = await python();

    expect(storageOn(summaries, "delete_item", 400)).toEqual([]);
    expect(storageOn(summaries, "delete_item", 404)).toEqual([
      "read item@57",
      "write audit@63",
      "write ?@64",
    ]);
  });

  it("says which line each effect was written on", async () => {
    const summaries = await python();

    expect(everyEffect(summaries).filter((one) => !one.location)).toEqual([]);
  });
});

describe("Ruby: a Rails action over ActiveRecord", () => {
  it("leaves the update off the paths that respond before it", async () => {
    const summaries = await ruby();

    expect(storageOn(summaries, "update", 404)).toEqual(["read Item@6"]);
    expect(storageOn(summaries, "update", 403)).toEqual(["read Item@6"]);
    expect(storageOn(summaries, "update", 200)).toEqual([
      "read Item@6",
      "write Item@10",
    ]);
  });

  it("keeps a write an earlier pass of the block made, and drops the one after the block", async () => {
    const summaries = await ruby();

    expect(storageOn(summaries, "create", 400)).toEqual(["write Item@17"]);
  });

  it("keeps cleanup on a path that left the begin, and off one that left before it", async () => {
    const summaries = await ruby();

    expect(storageOn(summaries, "destroy", 400)).toEqual([]);
    expect(storageOn(summaries, "destroy", 404)).toEqual([
      "read Item@27",
      "write Audit@32",
    ]);
  });

  it("says which line each effect was written on", async () => {
    const summaries = await ruby();

    expect(everyEffect(summaries).filter((one) => !one.location)).toEqual([]);
  });
});
