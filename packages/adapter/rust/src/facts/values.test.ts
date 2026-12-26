import { describe, expect, it } from "vitest";

import {
  askResolution,
  writtenValueOf,
  writtenValuesOf,
} from "@suss/resolution";

import { expressionFacts } from "../macros/__fixtures__/expressionFacts.js";
import { nodeKey, valueKeyOf } from "./keys.js";

import type { FactsOf } from "../macros/__fixtures__/expressionFacts.js";

describe("calls", () => {
  const SOURCE = `
fn dispatch(courier: &Courier, parcel: Parcel) -> Receipt {
    let label = courier.label(parcel.id, "express");
    courier.send(fetch_rate().await?, &label)
}
`;

  it("states a call with its callee and each argument by position", async () => {
    const at = await expressionFacts(SOURCE);
    expect(at.rowsAt("call", 'courier.label(parcel.id, "express")')).toEqual([
      ['courier.label(parcel.id, "express")', "courier.label"],
    ]);
    expect(at.rowsAt("callArg", 'courier.label(parcel.id, "express")')).toEqual(
      [
        ['courier.label(parcel.id, "express")', "0", "parcel.id"],
        ['courier.label(parcel.id, "express")', "1", '"express"'],
      ],
    );
  });

  it("keys an argument through & and .await, and states ? as reading the value inside an Ok or a Some", async () => {
    const at = await expressionFacts(SOURCE);
    expect(
      at.rowsAt("callArg", "courier.send(fetch_rate().await?, &label)"),
    ).toEqual([
      ["courier.send(fetch_rate().await?, &label)", "0", "fetch_rate().await?"],
      ["courier.send(fetch_rate().await?, &label)", "1", "label"],
    ]);
    expect(at.rowsAt("readsProperty", "fetch_rate().await?")).toEqual([
      ["fetch_rate().await?", "fetch_rate()", "Ok::0"],
      ["fetch_rate().await?", "fetch_rate()", "Some::0"],
    ]);
    expect(at.rowsAt("fallbackBranch", "fetch_rate().await?")).toEqual([]);
  });

  it("calls a method through its field expression, and puts each call in the function", async () => {
    const at = await expressionFacts(SOURCE);
    expect(
      at.rowsAt("call", "courier.send(fetch_rate().await?, &label)"),
    ).toEqual([["courier.send(fetch_rate().await?, &label)", "courier.send"]]);
    expect(
      at
        .rows("readsProperty")
        .filter(([read]) => read !== "fetch_rate().await?"),
    ).toEqual([]);
    expect(at.rows("makesCall").map(([, call]) => call)).toEqual([
      'courier.label(parcel.id, "express")',
      "courier.send(fetch_rate().await?, &label)",
      "fetch_rate()",
    ]);
  });

  it("knows a call in a test module or a method from one in plain code", async () => {
    const at = await expressionFacts(`
fn ship() { post_office(); }
impl Depot { fn open(&self) { unlock(); } }
#[cfg(test)]
mod checks { fn rehearse() { dry_run(); } }
#[test]
fn drill() { practice(); }
`);
    expect(at.rows("callOutsideTests").flat()).toEqual([
      "post_office()",
      "unlock()",
    ]);
    expect(at.rows("callOutsideMethod").flat()).toEqual([
      "post_office()",
      "dry_run()",
      "practice()",
    ]);
  });

  it("puts every call of a test file in tests", async () => {
    const at = await expressionFacts("fn ship() { post_office(); }\n", {
      inTests: true,
    });
    expect(at.rows("call").flat()).toEqual(["post_office()", "post_office"]);
    expect(at.rows("callOutsideTests")).toEqual([]);
  });
});

describe("literals and collections", () => {
  it("states a struct literal as a call of its type with each field, and its base as a spread after them", async () => {
    const at = await expressionFacts(`
fn build(weight: u32, base: Parcel) -> Parcel {
    Parcel { weight, zone: Zone::North, ..base }
}
`);
    const literal = "Parcel { weight, zone: Zone::North, ..base }";
    expect(at.rowsAt("call", literal)).toEqual([[literal, "Parcel"]]);
    expect(at.rowsAt("callArgCount", literal)).toEqual([[literal, "2"]]);
    expect(at.rowsAt("holdsProperty", literal)).toEqual([
      [literal, "weight", "weight"],
      [literal, "zone", "Zone::North"],
    ]);
    expect(at.rowsAt("writtenEntryAt", literal)).toEqual([
      [literal, "0", "weight", "value"],
      [literal, "1", "Zone::North", "value"],
      [literal, "2", "base", "spread"],
    ]);
    expect(at.rows("holdsUnderKey")).toEqual([]);
  });

  it("states a tuple and an array by position, and a repeat by its element", async () => {
    const at = await expressionFacts(`
fn pack() { let pair = (1, "box"); let crates = [crate_a, crate_b]; let pallet = [0u8; 16]; }
`);
    expect(at.rowsAt("holdsProperty", '(1, "box")')).toEqual([
      ['(1, "box")', "0", "1"],
      ['(1, "box")', "1", '"box"'],
    ]);
    expect(at.rowsAt("writtenEntryAt", "[crate_a, crate_b]")).toEqual([
      ["[crate_a, crate_b]", "0", "crate_a", "value"],
      ["[crate_a, crate_b]", "1", "crate_b", "value"],
    ]);
    expect(at.rows("eachElement")).toEqual([["[0u8; 16]", "0u8"]]);
  });

  it("reads an entry under a written key, and any entry under a worked-out one", async () => {
    const at = await expressionFacts(`
fn look(rates: Rates, zone: usize) { let a = rates["north"]; let b = rates[zone]; let c = rates[1..3]; }
`);
    expect(at.rows("readsEntry")).toEqual([
      ['rates["north"]', "rates", "north"],
    ]);
    expect(at.rows("readsKeyed")).toEqual([["rates[zone]", "rates", "zone"]]);
    expect(at.rows("choosesWrittenEntry")).toEqual([["rates[zone]", "rates"]]);
  });

  it("states -x and !x as written values, and keys *x as x", async () => {
    const at = await expressionFacts(
      "fn net(gross: i32, held: bool, rate: &i32) -> i32 { let a = -gross; let b = !held; *rate }\n",
    );
    expect(at.rows("writtenValue").flat()).toEqual(["-gross", "!held"]);
    expect(at.rows("returnsValue").map(([, value]) => value)).toEqual(["rate"]);
  });

  it("states what a comparison compares", async () => {
    const at = await expressionFacts(
      "fn heavy(w: u32) -> bool { w >= LIMIT && w + 1 != 0 }\n",
    );
    expect(at.rows("comparesWith")).toEqual([
      ["w >= LIMIT", "w", ">=", "LIMIT"],
      ["w + 1 != 0", "w + 1", "!=", "0"],
    ]);
  });
});

describe("branches", () => {
  it("states each branch of an if and a match that gives a value", async () => {
    const at = await expressionFacts(`
fn fee(zone: Zone) -> u32 {
    let base = if express { 20 } else { 10 };
    match zone {
        Zone::North => base,
        Zone::South => { base + 5 }
        Zone::Lost => return 0,
        _ => panic!("no zone"),
    }
}
`);
    expect(
      at.rowsAt("conditionalBranch", "if express { 20 } else { 10 }"),
    ).toEqual([
      ["if express { 20 } else { 10 }", "20"],
      ["if express { 20 } else { 10 }", "10"],
    ]);
    expect(
      at.rows("conditionalBranch").filter(([m]) => m?.startsWith("match")),
    ).toEqual([
      [expect.stringMatching(/^match/), "base"],
      [expect.stringMatching(/^match/), "base + 5"],
    ]);
  });

  it("states no branch for an if without an else", async () => {
    const at = await expressionFacts("fn note() { if late { warn(); } }\n");
    expect(at.rows("conditionalBranch")).toEqual([]);
  });

  it("states no branch for an if branch that panics or returns", async () => {
    const at = await expressionFacts(`
fn rate(express: bool, weight: u32) -> u32 {
    let fee = if express { panic!("closed") } else { 10 };
    let late = if weight > 9 { return 0; } else { weight };
    fee + late
}
`);
    expect(at.rows("conditionalBranch").map(([, value]) => value)).toEqual([
      "10",
      "weight",
    ]);
  });

  it("falls back from the value inside an Option to the value unwrap_or gives", async () => {
    const at = await expressionFacts(`
fn pick(a: Option<u32>, b: Option<u32>, c: Option<u32>, d: Option<u32>) {
    let w = a.unwrap_or(1);
    let x = b.unwrap_or_else(|| 2);
    let y = c.unwrap_or_default();
    let z = d.unwrap_or_else(fallback_weight);
}
`);
    const shown = (key: string): string => {
      const inside = /^(.*)#inside$/.exec(key);
      return inside === null ? key : `inside ${at.textOf(inside[1] ?? "")}`;
    };
    expect(
      at
        .rows("fallbackBranch")
        .map(([call, branch]) => [call, shown(branch ?? "")]),
    ).toEqual([
      ["a.unwrap_or(1)", "inside a.unwrap_or(1)"],
      ["a.unwrap_or(1)", "1"],
      ["b.unwrap_or_else(|| 2)", "inside b.unwrap_or_else(|| 2)"],
      ["b.unwrap_or_else(|| 2)", "2"],
      ["c.unwrap_or_default()", "inside c.unwrap_or_default()"],
      ["c.unwrap_or_default()", "()"],
      [
        "d.unwrap_or_else(fallback_weight)",
        "inside d.unwrap_or_else(fallback_weight)",
      ],
      ["d.unwrap_or_else(fallback_weight)", "(fallback_weight)"],
    ]);
    expect(
      at
        .rows("readsProperty")
        .filter(([read]) => shown(read ?? "") === "inside a.unwrap_or(1)"),
    ).toEqual([
      [`${at.db.facts("call")[0]?.[0]}#inside`, "a", "Ok::0"],
      [`${at.db.facts("call")[0]?.[0]}#inside`, "a", "Some::0"],
    ]);
  });
});

describe("functions", () => {
  it("states a closure and an async block as functions inside the one they are written in", async () => {
    const at = await expressionFacts(`
fn route(stops: Vec<Stop>) -> Plan {
    let near = stops.iter().filter(|s| s.close).count();
    let later = async move { near };
    Plan::new(near)
}
`);
    expect(at.rows("inlineFn").flat()).toEqual([
      "|s| s.close",
      "async move { near }",
    ]);
    expect(at.rows("func").flat()).toEqual(["async move { near }"]);
    expect(at.rows("containsFn").map(([, inner]) => inner)).toEqual([
      "|s| s.close",
      "async move { near }",
    ]);
    expect(
      at.rows("returnsValue").map(([fn, value]) => [fn?.slice(0, 8), value]),
    ).toEqual([
      ["fn route", "Plan::new(near)"],
      ["|s| s.cl", "s.close"],
      ["async mo", "near"],
    ]);
  });

  it("states what return gives, and nothing for a fn with no return type", async () => {
    const at = await expressionFacts(`
fn first(stops: &[Stop]) -> Option<Stop> { if stops.is_empty() { return None; } Some(stops[0]) }
fn log(stop: Stop) { record(stop) }
`);
    expect(at.rows("returnsValue").map(([, value]) => value)).toEqual([
      "Some(stops[0])",
      "None",
    ]);
  });

  it("states a block and an unsafe block written as values as passing on their tail", async () => {
    const at = await expressionFacts(`
fn weigh(scale: &Scale) -> u32 {
    let tare = { scale.zero(); scale.read() };
    let raw = unsafe { scale.raw() };
    tare + raw
}
`);
    expect(at.rows("fallbackBranch")).toEqual([
      ["{ scale.zero(); scale.read() }", "scale.read()"],
      ["unsafe { scale.raw() }", "scale.raw()"],
    ]);
  });

  it("gives each value a block can end with when a cfg leaves one out of some builds, and none that only a test build has", async () => {
    const at = await expressionFacts(`
fn weigh(scale: &Scale) -> u32 {
    #[cfg(feature = "tare")]
    { scale.net() }
    #[cfg(not(feature = "tare"))]
    scale.gross()
}

fn label() -> Label {
    #[cfg(not(test))]
    { print() }
    #[cfg(test)]
    { stub() }
}
`);
    const ofWholeBody = at
      .rows("fallbackBranch")
      .filter(([block]) => block?.includes("#[cfg"));
    expect(ofWholeBody.map(([, value]) => value)).toEqual([
      "scale.net()",
      "scale.gross()",
    ]);
    expect(at.rows("returnsValue").map(([, value]) => value)).toEqual([
      expect.stringContaining("scale.net()"),
      "print()",
    ]);
  });

  it("gives only what a function returns when every way its body can end under a cfg is a return", async () => {
    const at = await expressionFacts(`
fn weigh(scale: &Scale) -> u32 {
    #[cfg(feature = "tare")]
    { return scale.net(); }
    #[cfg(not(feature = "tare"))]
    { return scale.gross(); }
}
`);
    expect(at.rows("returnsValue").map(([, value]) => value)).toEqual([
      "scale.net()",
      "scale.gross()",
    ]);
  });

  it("gives no value for a block that ends with a statement, or an empty one", async () => {
    const at = await expressionFacts(
      "fn weigh(scale: &Scale) { let a = { let t = scale.read(); }; let b = {}; }\n",
    );
    expect(at.rows("fallbackBranch")).toEqual([]);
    expect(at.rows("writtenValue").flat()).toEqual(["scale.read()"]);
  });

  it("states no value for a bare return, or a closure or a block that ends with a call statement", async () => {
    const at = await expressionFacts(`
fn ship(parcel: Parcel) {
    if parcel.held { return; }
    let log = || { record(parcel.id); };
    let noted = { record(parcel.id); };
}
`);
    expect(at.rows("returnsValue")).toEqual([]);
    expect(at.rows("fallbackBranch")).toEqual([]);
  });

  it("states a closure written outside any function as a function inside none", async () => {
    const at = await expressionFacts(
      "static ZONES: Lazy<Vec<Zone>> = Lazy::new(|| load_zones());\n",
    );
    expect(at.rows("inlineFn").flat()).toEqual(["|| load_zones()"]);
    expect(at.rows("containsFn")).toEqual([]);
    expect(at.rows("returnsValue")).toEqual([
      ["|| load_zones()", "load_zones()"],
    ]);
  });
});

/**
 * States the binds the name facts state for the lets of a test source:
 * each let binds its value, and each read of a let's name binds the let.
 * Returns each let's key by its name.
 */
function bindLets(at: FactsOf): Map<string, string> {
  const lets = new Map<string, string>();
  for (const declaration of at.root.descendantsOfType("let_declaration")) {
    const pattern = declaration.childForFieldName("pattern");
    const value = declaration.childForFieldName("value");
    if (pattern !== null && value !== null) {
      lets.set(pattern.text, nodeKey(at.path, pattern));
      at.db.add("binds", [
        nodeKey(at.path, pattern),
        valueKeyOf(at.path, value),
      ]);
    }
  }

  for (const read of at.root.descendantsOfType("identifier")) {
    const declared = lets.get(read.text);
    if (declared !== undefined && read.parent?.type !== "let_declaration") {
      at.db.add("binds", [nodeKey(at.path, read), declared]);
    }
  }
  return lets;
}

describe("what a name reading a pass-through or a fallback settles on", () => {
  const SOURCE = `
fn weigh(spare: Option<u32>) -> Result<u32, Fault> {
    let tare = "light";
    let raw = unsafe { tare };
    let boxed = { tare };
    let wrapped = Some(tare);
    let failed = Err(tare);
    let qualified = Result::Ok(tare);
    let either = wrapped.unwrap_or("heavy");
    let maybe = spare.unwrap_or("heavy");
    let parked = None;
    Ok(1)
}
`;

  async function settled(): Promise<{
    at: FactsOf;
    lets: Map<string, string>;
    ask: (keys: readonly string[]) => void;
  }> {
    const at = await expressionFacts(SOURCE);
    const lets = bindLets(at);
    const ask = (keys: readonly string[]): void => {
      askResolution(at.db, keys);
    };
    ask([...lets.values()]);
    return { at, lets, ask };
  }

  it.each(["raw", "boxed"])(
    "settles %s on the value it passes through, and on nothing else",
    async (name) => {
      const { at, lets, ask } = await settled();
      const key = lets.get(name) ?? "";
      expect(writtenValuesOf(at.db, key, ask).map(at.textOf)).toEqual([
        '"light"',
      ]);
      expect(at.textOf(writtenValueOf(at.db, key, ask) ?? "")).toBe('"light"');
    },
  );

  it.each([
    ["wrapped", "Some(tare)"],
    ["failed", "Err(tare)"],
    ["qualified", "Result::Ok(tare)"],
  ])("settles %s on the variant it is written as", async (name, written) => {
    const { at, lets, ask } = await settled();
    const key = lets.get(name) ?? "";
    expect(at.textOf(writtenValueOf(at.db, key, ask) ?? "")).toBe(written);
  });

  it("reads unwrap_or as one of its branches, and as the fallback whole when both settle", async () => {
    const { at, lets, ask } = await settled();
    const either = lets.get("either") ?? "";
    expect(writtenValuesOf(at.db, either, ask).map(at.textOf).sort()).toEqual([
      '"heavy"',
      '"light"',
    ]);
    expect(at.textOf(writtenValueOf(at.db, either, ask) ?? "")).toBe(
      'wrapped.unwrap_or("heavy")',
    );
    expect(
      at.textOf(writtenValueOf(at.db, lets.get("maybe") ?? "", ask) ?? ""),
    ).toBe('"heavy"');
  });

  it("settles a name written as None on None", async () => {
    const { at, lets, ask } = await settled();
    expect(
      at.textOf(writtenValueOf(at.db, lets.get("parked") ?? "", ask) ?? ""),
    ).toBe("None");
  });
});

describe("the prelude's variants", () => {
  it("states Ok, Err and Some as an object of their variant with the value inside as its field 0, and not as calls", async () => {
    const at = await expressionFacts(`
fn settle(bill: Bill) -> Result<Option<u32>, Fault> {
    let paid = Some(bill.total);
    let late = Result::Err(Fault::Late);
    let typed = Ok::<u32, Fault>(bill.total);
    let other = Status::Ok(bill.total);
    Ok(paid)
}
`);
    expect(at.rows("holdsProperty")).toEqual([
      ["Some(bill.total)", "Some::0", "bill.total"],
      ["Result::Err(Fault::Late)", "Err::0", "Fault::Late"],
      ["Ok::<u32, Fault>(bill.total)", "Ok::0", "bill.total"],
      ["Ok(paid)", "Ok::0", "paid"],
    ]);
    expect(at.rows("objectValue").flat()).toEqual([
      "Some(bill.total)",
      "Result::Err(Fault::Late)",
      "Ok::<u32, Fault>(bill.total)",
      "Ok(paid)",
    ]);
    expect(at.rows("fallbackBranch")).toEqual([]);
    expect(at.rows("call")).toEqual([["Status::Ok(bill.total)", "Status::Ok"]]);
  });

  it("states None as a placeholder value where it is written as a value, and not in a pattern, a use or a declaration", async () => {
    const at = await expressionFacts(`
use std::option::Option::None;
enum Shelf { None, Top }
fn hold(slot: Option<u32>) -> Option<u32> {
    let empty = None;
    let level = Shelf::None;
    if let None = slot { return Option::None; }
    match slot { Some(0) | None => keep(None), Some(n) => Some(n) }
}
`);
    const placeholders = at.rows("placeholderValue").flat();
    expect(placeholders).toEqual(["None", "Option::None", "None"]);
    expect(at.rows("writtenValue").flat()).toEqual(
      expect.arrayContaining(placeholders),
    );
  });

  it.todo("reads Ok as a call when the file declares an Ok of its own");
});
