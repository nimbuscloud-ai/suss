import fs from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import {
  askResolution,
  writtenValueOf,
  writtenValuesOf,
} from "@suss/resolution";

import { lines, rustFixture } from "../__fixtures__/rustProject.js";

import type { RustFixture } from "../__fixtures__/rustProject.js";

let fixture: RustFixture | null = null;

afterEach(() => {
  fixture?.remove();
  fixture = null;
});

const SOURCE = lines(
  "enum Fault { Stale, Torn(u8), Split(u8, u8) }",
  "fn second() {",
  "    let split = Fault::Split(1, 2);",
  "    if let Fault::Split(_, right) = split {}",
  "}",
  "struct Wrapped(u8, &'static str);",
  "fn unwrap_pair() {",
  '    let pair = Wrapped(4, "four");',
  "    let first = pair.0;",
  "    let second = pair.1;",
  "}",
  "fn load(fresh: bool) -> Result<&'static str, Fault> {",
  "    if fresh {",
  "        return Err(Fault::Stale);",
  "    }",
  '    Ok("light")',
  "}",
  "fn weigh(spare: Option<&'static str>) -> Result<u32, Fault> {",
  '    let tare = "light";',
  "    let raw = unsafe { tare };",
  "    let checked = load(true)?;",
  "    let unwrapped = load(true).unwrap();",
  '    let expected = load(true).expect("a weight");',
  '    let either = load(true).unwrap_or("heavy");',
  '    let maybe = spare.unwrap_or("heavy");',
  "    let failed = Err(Fault::Stale);",
  "    let torn = Fault::Torn(7);",
  "    let parked = None;",
  "    if let Err(fault) = failed {}",
  '    match load(true) { Ok(kept) => kept, Err(_) => "dark" };',
  "    if let Fault::Torn(size) = torn {}",
  "    Ok(1)",
  "}",
);

interface Settled {
  /** The one expression the name settles on, as the text it covers. */
  readonly one: string | null;
  /** Every expression the name can be, as the text each covers. */
  readonly every: string[];
}

async function settledOf(name: string): Promise<Settled> {
  fixture = await rustFixture({ "src/main.rs": SOURCE });
  const app = fixture;
  const text = fs.readFileSync(app.path("src/main.rs"), "utf8");
  const textOf = (key: string): string => {
    const span = /:(\d+)-(\d+)$/.exec(key);
    return span === null ? key : text.slice(Number(span[1]), Number(span[2]));
  };
  const key = app.key("src/main.rs", name, "identifier");
  const ask = (keys: readonly string[]): void => {
    askResolution(app.db, keys);
  };
  ask([key]);
  const one = writtenValueOf(app.db, key, ask);
  return {
    one: one === null ? null : textOf(one),
    every: writtenValuesOf(app.db, key, ask).map(textOf).sort(),
  };
}

describe("a Result or an Option read through ? and the unwrap family", () => {
  it.each(["checked =", "unwrapped =", "expected ="])(
    "reads %s off the Ok a function returns, and nothing off its Err",
    async (name) => {
      expect(await settledOf(name)).toEqual({
        one: '"light"',
        every: ['"light"'],
      });
    },
  );

  it("reads unwrap_or as the value inside the Ok or the default, and both when both settle", async () => {
    expect(await settledOf("either =")).toEqual({
      one: 'load(true).unwrap_or("heavy")',
      every: ['"heavy"', '"light"'],
    });
    expect((await settledOf("maybe =")).one).toBe('"heavy"');
  });

  it("keeps an Err as the value a name has, with the error inside it", async () => {
    expect(await settledOf("failed =")).toEqual({
      one: "Err(Fault::Stale)",
      every: ["Err(Fault::Stale)"],
    });
    expect((await settledOf("fault)")).one).toBe("Stale");
  });

  it("gives an arm's pattern only what its own variant has inside", async () => {
    expect(await settledOf("kept)")).toEqual({
      one: '"light"',
      every: ['"light"'],
    });
  });

  it("gives a variant's positional field the argument its construction passes", async () => {
    expect(await settledOf("size)")).toEqual({ one: "7", every: ["7"] });
  });

  it("counts a _ in a pattern as a position", async () => {
    expect((await settledOf("right)")).one).toBe("2");
  });

  it("gives a tuple struct's field the argument at its position", async () => {
    expect((await settledOf("first =")).one).toBe("4");
    expect((await settledOf("second =")).one).toBe('"four"');
  });

  it("passes a value on through unsafe and leaves None a placeholder", async () => {
    expect((await settledOf("raw =")).one).toBe('"light"');
    expect((await settledOf("parked =")).one).toBe("None");
  });
});
