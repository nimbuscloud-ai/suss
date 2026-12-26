import { describe, expect, it } from "vitest";

import { parseRust } from "../parser.js";
import { armCondition, defaultArmOf, matchesAll } from "./matchArms.js";

import type { RustNode } from "../parser.js";

/** The arms of the first `match` in `source`. */
async function armsOf(source: string): Promise<RustNode[]> {
  const tree = await parseRust(`fn f() { ${source} }`);
  return tree.rootNode
    .descendantsOfType("match_arm")
    .filter((arm) => arm.parent?.parent?.type === "match_expression");
}

async function conditions(source: string): Promise<string[]> {
  const arms = await armsOf(source);
  return arms.map((arm, at) => armCondition("pet", arms.slice(0, at), arm));
}

describe("an arm's condition", () => {
  it("is its own test when no earlier arm can match the same value", async () => {
    expect(
      await conditions(
        "match pet { Some(Kind::Cat) => 1, Some(Kind::Dog) => 2, None => 3 }",
      ),
    ).toEqual([
      "pet matches Some(Kind::Cat)",
      "pet matches Some(Kind::Dog)",
      "pet matches None",
    ]);
  });

  it("says an earlier guarded arm on the same variant did not match", async () => {
    expect(
      await conditions(
        "match pet { Ok(age) if age > 9 => 1, Err(_) => 2, Ok(age) => 3 }",
      ),
    ).toEqual([
      "pet matches Ok(age) && age > 9",
      "pet matches Err(_)",
      "!(pet matches Ok(age) && age > 9) && pet matches Ok(age)",
    ]);
  });

  it("compares the literals inside a variant", async () => {
    expect(
      await conditions(
        "match pet { Some(1) => 1, Some(2) => 2, Some(n) => 3 }",
      ),
    ).toEqual([
      "pet matches Some(1)",
      "pet matches Some(2)",
      "!(pet matches Some(1)) && !(pet matches Some(2)) && pet matches Some(n)",
    ]);
  });

  it("groups an or-pattern that comes after an arm it overlaps", async () => {
    expect(
      await conditions(
        "match pet { Kind::Cat => 1, Kind::Cat | Kind::Dog => 2, _ => 3 }",
      ),
    ).toEqual([
      "pet matches Kind::Cat",
      "!(pet matches Kind::Cat) && (pet matches Kind::Cat || pet matches Kind::Dog)",
      expect.any(String),
    ]);
  });

  it("compares tuples part by part", async () => {
    expect(
      await conditions(
        "match pet { (1, _) => 1, (2, _) => 2, (_, 3) => 3, _ => 4 }",
      ),
    ).toEqual([
      "pet matches (1, _)",
      "pet matches (2, _)",
      "!(pet matches (1, _)) && !(pet matches (2, _)) && pet matches (_, 3)",
      expect.any(String),
    ]);
  });

  it("leaves a block comment out when it compares parts", async () => {
    expect(
      await conditions("match pet { (/* age */ 1, _) => 1, (2, _) => 2 }"),
    ).toEqual(["pet matches (/* age */ 1, _)", "pet matches (2, _)"]);
  });

  it("reads two constants as able to be equal", async () => {
    expect(
      await conditions("match pet { MAX => 1, LIMIT => 2, _ => 3 }"),
    ).toEqual([
      "pet matches MAX",
      "!(pet matches MAX) && pet matches LIMIT",
      expect.any(String),
    ]);
  });
});

describe("the arm that runs when no other does", () => {
  it("is the first one that matches everything", async () => {
    expect(
      defaultArmOf(
        await armsOf("match pet { 1 => 1, ref other => 2, _ => 3 }"),
      ),
    ).toBe(1);
  });

  it("is found when a comment is written inside its pattern", async () => {
    expect(
      defaultArmOf(
        await armsOf(
          "match pet { (1, 2) => 1, (age, /* any */ _) => 2, (3, 4) => 3 }",
        ),
      ),
    ).toBe(1);
  });

  it("is the last arm when it has no guard and none matches everything", async () => {
    expect(
      defaultArmOf(await armsOf("match pet { Ok(a) => 1, Err(e) => 2 }")),
    ).toBe(1);
  });

  it("is none when the last arm has a guard", async () => {
    expect(
      defaultArmOf(await armsOf("match pet { true => 1, false if late => 2 }")),
    ).toBe(-1);
  });
});

describe("a pattern that matches everything", () => {
  it("is a lowercase name or a tuple of them, and not a capitalized name", async () => {
    const arms = await armsOf(
      "match pet { (a, _) => 1, None => 2, mut b => 3 }",
    );
    const patterns = arms.map(
      (arm) => arm.childForFieldName("pattern")?.namedChildren[0] ?? null,
    );
    expect(patterns.map(matchesAll)).toEqual([true, false, true]);
  });
});
