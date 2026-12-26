import { describe, expect, it } from "vitest";

import { enumerateStructuredPaths } from "@suss/extractor";

import { parseRust } from "../parser.js";
import { lowerRustBody, pathKeyOf } from "./lowering.js";

import type { ConditionInfo } from "@suss/extractor";
import type { RustNode } from "../parser.js";

interface Lowered {
  /** Each exit as `kind text`, with its paths after a colon, one per line. */
  exits(): string[];
  /** Each path to the key of the node of `type` whose text starts with `text`. */
  pathsTo(text: string, type: string): string[];
  fallthrough(): string[];
  unplaced(): string[];
}

const render = (path: readonly ConditionInfo<RustNode>[]): string =>
  path
    .map((one) =>
      one.polarity === "positive" ? one.sourceText : `not ${one.sourceText}`,
    )
    .join(", ");

const CALLS = ["call_expression", "macro_invocation"];

/** Lowers the function, closure or `async` block of `type` that starts first in `source`, with the key of every call as a terminal. */
async function lower(source: string, type = "function_item"): Promise<Lowered> {
  const tree = await parseRust(source);
  const fn = tree.rootNode.descendantsOfType(type)[0];
  if (fn === undefined) {
    throw new Error(`no ${type}`);
  }
  const keys = fn.descendantsOfType(CALLS).flatMap((call) => {
    const key = pathKeyOf(call);
    return key === null ? [] : [key];
  });
  const lowered = lowerRustBody(fn, { terminals: keys });
  const result = enumerateStructuredPaths({
    statements: lowered.statements,
    terminalsByStmt: lowered.terminalsByStmt,
  });
  const pathsOf = (terminal: unknown): string[] =>
    (result.byTerminal.get(terminal as RustNode) ?? []).map(render);
  return {
    exits: () =>
      lowered.exits.map(
        (exit) =>
          `${exit.kind} ${exit.node.text}: ${pathsOf(exit).join(" | ")}`,
      ),
    pathsTo: (text, nodeType) => {
      const node = fn
        .descendantsOfType(nodeType)
        .find((one) => one.text.startsWith(text));
      const key = node === undefined ? null : pathKeyOf(node);
      if (key === null) {
        throw new Error(`no key for ${nodeType} ${text}`);
      }
      return pathsOf(keys.find((one) => one.id === key.id));
    },
    fallthrough: () => result.fallthrough.map(render),
    unplaced: () =>
      lowered.unplaced.map(({ kind, node }) => `${kind} ${node.text}`),
  };
}

describe("statements a cfg picks between", () => {
  it("returns from each one, under its cfg", async () => {
    const at = await lower(`fn store() -> Store {
    #[cfg(feature = "s3")]
    { return bucket(); }
    #[cfg(not(feature = "s3"))]
    { disk() }
}`);
    expect(at.exits()).toEqual([
      'return return bucket(): cfg(feature = "s3")',
      'return disk(): not cfg(feature = "s3")',
    ]);
    expect(at.fallthrough()).toEqual([]);
  });

  it("goes on past one a build may leave out, and puts one only a test build runs under its cfg", async () => {
    const at = await lower(`fn store() -> Store {
    #[cfg(feature = "s3")]
    // The bucket keeps every pet.
    return bucket();
    #[cfg(test)]
    prepare();
    disk()
}`);
    expect(at.exits()).toEqual([
      'return return bucket(): cfg(feature = "s3")',
      'return disk(): not cfg(feature = "s3")',
    ]);
    expect(at.pathsTo("prepare", "expression_statement")).toEqual([
      'not cfg(feature = "s3"), cfg(test)',
    ]);
  });
});

describe("a tail expression", () => {
  it("returns from each arm of a tail match", async () => {
    const at = await lower(`fn show(found: Result<Pet, Gone>) -> Reply {
    match found {
        Ok(pet) => Json(pet).into_reply(),
        Err(_) => Code::MISSING.into_reply(),
    }
}`);
    expect(at.exits()).toEqual([
      "return Json(pet).into_reply(): found matches Ok(pet)",
      "return Code::MISSING.into_reply(): not found matches Ok(pet)",
    ]);
  });

  it("returns from each arm of a tail if, and from the tail of a block arm", async () => {
    const at = await lower(`fn pick(small: bool) -> Size {
    if small {
        note();
        Size::Small
    } else if wide() {
        Size::Wide
    } else {
        Size::Large
    }
}`);
    expect(at.exits()).toEqual([
      "return Size::Small: small",
      "return Size::Wide: not small, wide()",
      "return Size::Large: not small, not wide()",
    ]);
  });

  it("is no return in a function that returns ()", async () => {
    const at = await lower(`fn tidy(full: bool) {
    if full { sweep(); }
    finish()
}`);
    expect(at.exits()).toEqual([]);
    expect(at.fallthrough()).toEqual([""]);
  });

  it("returns nothing from a tail if with no else", async () => {
    const at = await lower(
      "let run = |ready: bool| { if ready { go(); } };",
      "closure_expression",
    );
    expect(at.exits()).toEqual([]);
  });

  it("returns the value a tail loop breaks with, after the loop", async () => {
    const at = await lower(`fn poll(queue: &Queue) -> Item {
    loop {
        if let Some(item) = queue.next() {
            break item;
        }
    }
}`);
    expect(at.exits()).toEqual([
      "return loop {\n        if let Some(item) = queue.next() {\n            break item;\n        }\n    }: ",
    ]);
  });

  it("returns a closure's expression body", async () => {
    const at = await lower("let double = |n: u8| n * 2;", "closure_expression");
    expect(at.exits()).toEqual(["return n * 2: "]);
  });

  it("returns nothing from a closure with an empty block", async () => {
    const at = await lower("fn wait() { run(|| {}); }", "closure_expression");
    expect(at.exits()).toEqual([]);
    expect(at.fallthrough()).toEqual([""]);
  });

  it("goes into an unsafe block and parentheses", async () => {
    const at = await lower(`fn peek(raw: *const u8) -> Result<u8, Gone> {
    unsafe { (if raw.is_null() { Err(Gone) } else { Ok(*raw) }) }
}`);
    expect(at.exits()).toEqual([
      "return Err(Gone): raw.is_null()",
      "return Ok(*raw): not raw.is_null()",
    ]);
  });
});

describe("a return", () => {
  it("of a match returns from each arm", async () => {
    const at = await lower(`fn grade(score: u8, strict: bool) -> Grade {
    if strict {
        return match score {
            100 => Grade::Top,
            _ => Grade::Pass,
        };
    }
    Grade::Pass
}`);
    expect(at.exits()).toEqual([
      "return Grade::Top: strict, score == 100",
      "return Grade::Pass: strict, not score == 100",
      "return Grade::Pass: not strict",
    ]);
  });
});

describe("a question mark", () => {
  it("returns when its operand failed, and the paths past it have the operand succeeding", async () => {
    const at = await lower(`fn load(id: u32) -> Result<Pet, Gone> {
    let row = store.get(id).await?;
    Ok(row.into())
}`);
    expect(at.exits()).toEqual([
      "try store.get(id).await?: store.get(id).await failed",
      "return Ok(row.into()): not store.get(id).await failed",
    ]);
  });

  it("keys a call in its operand before the test, and the statement after it", async () => {
    const at = await lower(`fn save(pet: Pet) -> Result<(), Gone> {
    audit(check(pet.id)?);
    Ok(())
}`);
    expect(at.pathsTo("check(pet.id)", "call_expression")).toEqual([""]);
    expect(at.pathsTo("audit(", "call_expression")).toEqual([
      "not check(pet.id) failed",
    ]);
  });

  it("is both a return of a failure and of the value when it is the tail", async () => {
    const at = await lower(`fn inner() -> Result<u8, Gone> {
    outer()?
}`);
    expect(at.exits()).toEqual([
      "try outer()?: outer() failed",
      "return outer()?: not outer() failed",
    ]);
  });

  it("in a closure is the closure's, not the function's", async () => {
    const at = await lower(`fn each(pets: Vec<Pet>) -> Result<(), Gone> {
    let named = pets.iter().map(|pet| Ok(pet.name()?)).collect();
    Ok(())
}`);
    expect(at.exits()).toEqual(["return Ok(()): "]);
  });
});

describe("a let with an else", () => {
  it("runs the else block when the value does not match", async () => {
    const at = await lower(`fn find(id: u32) -> Option<Pet> {
    let Some(row) = cache.get(&id) else { return None };
    Some(row.clone())
}`);
    expect(at.exits()).toEqual([
      "return return None: !(cache.get(&id) matches Some(row))",
      "return Some(row.clone()): not !(cache.get(&id) matches Some(row))",
    ]);
    expect(at.pathsTo("cache.get", "call_expression")).toEqual([""]);
  });
});

describe("a match", () => {
  it("tests a literal with == and joins an or-pattern and a guard", async () => {
    const at = await lower(`fn grade(score: u8, strict: bool) -> Grade {
    match score {
        0 | 1 => return Grade::Low,
        n if n > 8 && strict => return Grade::Top,
        _ => {}
    }
    Grade::Mid
}`);
    expect(at.exits()).toEqual([
      "return return Grade::Low: score == 0 || score == 1",
      "return return Grade::Top: !(score == 0 || score == 1) && score matches n && n > 8 && strict",
      "return Grade::Mid: not score == 0 || score == 1, not !(score == 0 || score == 1) && score matches n && n > 8 && strict",
    ]);
  });

  it("leaves out the arms after one that matches everything", async () => {
    const at = await lower(`fn label(kind: Kind) -> &'static str {
    match kind {
        Kind::Cat => "cat",
        other => "pet",
        Kind::Dog => "dog",
    }
}`);
    expect(at.exits()).toEqual([
      'return "cat": kind matches Kind::Cat',
      'return "pet": not kind matches Kind::Cat',
    ]);
  });

  it("reads a match of a match's value in the order it runs", async () => {
    const at = await lower(`fn route(input: &str) -> Result<Reply, Gone> {
    let parsed = match parse(input) {
        Ok(value) => value,
        Err(problem) => return Err(problem.into()),
    };
    Ok(answer(parsed))
}`);
    expect(at.exits()).toEqual([
      "return return Err(problem.into()): not parse(input) matches Ok(value)",
      "return Ok(answer(parsed)): parse(input) matches Ok(value)",
    ]);
  });
});

describe("if let and while let", () => {
  it("tests the value against the pattern", async () => {
    const at = await lower(`fn first(pets: &[Pet]) -> Result<(), Gone> {
    if let Some(pet) = pets.first() && pet.ready {
        return Err(Gone);
    }
    while let Some(next) = feed.pop() {
        eat(next);
    }
    Ok(())
}`);
    expect(at.exits()).toEqual([
      "return return Err(Gone): pets.first() matches Some(pet) && pet.ready",
      "return Ok(()): not pets.first() matches Some(pet) && pet.ready",
    ]);
    expect(at.pathsTo("eat(", "call_expression")).toEqual([
      "not pets.first() matches Some(pet) && pet.ready, some iteration of: feed.pop() matches Some(next)",
    ]);
  });
});

describe("a panic", () => {
  it("is a throw wherever it is written, and the macros that return are not", async () => {
    const at = await lower(`fn must(level: u8) -> u8 {
    match level {
        0 => unreachable!("zero"),
        1 => std::todo!(),
        _ => { log!("ok"); level }
    }
}`);
    expect(at.exits()).toEqual([
      'panic unreachable!("zero"): level == 0',
      "panic std::todo!(): level == 1",
      "return level: not level == 0, not level == 1",
    ]);
  });
});

describe("loops and jumps", () => {
  it("reads a break out of a loop through a match as ending the path", async () => {
    const at = await lower(`fn drain(queue: &Queue) -> Result<(), Gone> {
    'outer: loop {
        for item in queue.items() {
            match item {
                Item::Stop => break 'outer,
                Item::Skip => continue,
                _ => use_it(item),
            }
        }
    }
    Ok(())
}`);
    expect(at.unplaced()).toEqual([]);
    expect(at.exits()).toEqual(["return Ok(()): "]);
    expect(at.pathsTo("use_it", "call_expression")).toEqual([
      "some iteration of: loop, some iteration of: for item in queue.items(), not item matches Item::Stop, not item matches Item::Skip",
    ]);
  });

  it("ends every path at a loop no break leaves", async () => {
    const at = await lower(`fn serve(port: u16) -> Result<(), Gone> {
    loop {
        accept(port)?;
    }
}`);
    expect(at.exits()).toEqual([
      "try accept(port)?: some iteration of: loop, accept(port) failed",
    ]);
    expect(at.fallthrough()).toEqual([]);
  });

  it("does not place a break out of a labeled block", async () => {
    const at = await lower(`fn size(full: bool) -> u8 {
    let size = 'pick: {
        if full { break 'pick 9; }
        1
    };
    size
}`);
    expect(at.unplaced()).toEqual(["labeledBreak break 'pick 9"]);
  });

  it("does not place a break with no loop around it in its own function", async () => {
    const at = await lower(
      "fn drain(items: &[u8]) { for _ in items { run(|| { break; }); } }",
      "closure_expression",
    );
    expect(at.unplaced()).toEqual(["labeledBreak break"]);
  });

  it("lists a guard's ? as an exit and does not place it", async () => {
    const at = await lower(`fn pick(found: Option<Pet>) -> Result<Pet, Gone> {
    match found {
        Some(pet) if allowed(&pet)? => Ok(pet),
        _ => Err(Gone),
    }
}`);
    expect(at.unplaced()).toEqual(["guard allowed(&pet)?"]);
    expect(at.exits().map((exit) => exit.split(":")[0])).toEqual([
      "try allowed(&pet)?",
      "return Ok(pet)",
      "return Err(Gone)",
    ]);
  });
});

describe("short-circuit operators", () => {
  it("runs the right side of && only when the left is true", async () => {
    const at = await lower(`fn check(fast: bool) -> Result<bool, Gone> {
    let ok = fast && probe()?;
    Ok(ok)
}`);
    expect(at.exits()).toEqual([
      "try probe()?: fast, probe() failed",
      "return Ok(ok): fast, not probe() failed | not fast",
    ]);
  });
});

describe("closures and async blocks", () => {
  it("lowers an async block as a function of its own", async () => {
    const at = await lower(
      "fn start() { spawn(async move { let pet = fetch().await?; Ok(pet) }); }",
      "async_block",
    );
    expect(at.exits()).toEqual([
      "try fetch().await?: fetch().await failed",
      "return Ok(pet): not fetch().await failed",
    ]);
  });

  it("keys a node in a closure on the closure's own body", async () => {
    const tree = await parseRust("fn f() { let g = |x: u8| work(x); }");
    const call = tree.rootNode
      .descendantsOfType("call_expression")
      .find((one) => one.text === "work(x)");
    expect(call === undefined ? null : pathKeyOf(call)?.text).toEqual(
      "work(x)",
    );
    const parameter = tree.rootNode.descendantsOfType("parameter")[0];
    expect(parameter === undefined ? "missing" : pathKeyOf(parameter)).toBe(
      null,
    );
  });

  it("keys nothing outside a function", async () => {
    const tree = await parseRust("const LIMIT: u8 = limit();");
    const call = tree.rootNode.descendantsOfType("call_expression")[0];
    expect(call === undefined ? "missing" : pathKeyOf(call)).toBe(null);
  });
});
