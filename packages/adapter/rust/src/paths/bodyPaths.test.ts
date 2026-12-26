import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lines, rustFixture } from "../__fixtures__/rustProject.js";
import { bodyReadingIn, rustBodyPaths } from "./bodyPaths.js";
import { NO_NAMES } from "./nameReading.js";
import { spawnedCallAt } from "./spawned.js";

import type { RustFixture } from "../__fixtures__/rustProject.js";
import type { RustNode } from "../parser.js";
import type { RustBodyPaths } from "./bodyPaths.js";

const MANIFEST = lines(
  "[package]",
  'name = "kennel"',
  'version = "0.1.0"',
  'edition = "2021"',
  "",
  "[dependencies]",
  'tokio = "1"',
);

let at: RustFixture;

beforeAll(async () => {
  at = await rustFixture({
    "Cargo.toml": MANIFEST,
    "src/lib.rs": lines(
      "mod problem;",
      "use problem::KennelResult;",
      "pub type Maybe<T> = Option<T>;",
      "pub struct Reply;",
      "pub enum Answer { Err(u8), Fine }",
      "fn fetch(id: u8) -> KennelResult<u8> {",
      "    if id == 0 { return Err(Problem); }",
      "    if id == 1 { return Result::Err(Problem); }",
      "    let row = lookup(id)?;",
      "    if row > 9 { return compute(row); }",
      "    Ok(row)",
      "}",
      "fn first(ids: &[u8]) -> Maybe<u8> {",
      "    let Some(id) = ids.first() else { return None };",
      "    Some(*id)",
      "}",
      "fn reply(ready: bool) -> Reply {",
      '    if !ready { panic!("not ready"); }',
      "    Reply",
      "}",
      "fn answer() -> Answer { use Answer::*; Err(3) }",
      "fn speak(loud: bool) -> impl Speak { if loud { Ok(Bark) } else { Quiet } }",
      "fn start(job: Job) {",
      "    tokio::spawn(async move { job.run().await });",
      "    std::thread::spawn(|| crunch());",
      "    spawn(job);",
      "    let count = job.total().unwrap();",
      "}",
      "fn spawn(job: Job) {}",
      "fn shout(id: u8) -> KennelResult<()> {",
      '    println!("{}", lookup(id)?);',
      '    tracing::info!(id = ?id, "looked up {:?}", id);',
      "    Ok(())",
      "}",
      'fn quit() -> ! { panic!("gone") }',
      "fn count() -> u8 { 3 }",
      "fn wrapped(id: u8) -> KennelResult<u8> {",
      "    if id == 0 { return (Err(Problem)); }",
      "    Ok(id)",
      "}",
      "fn noted(id: u8) -> KennelResult<u8> {",
      "    if id == 0 { return (/* none left */ Err(Problem)); }",
      "    Ok::<u8, Problem>(id)",
      "}",
      "fn launch(job: Job) {",
      "    tokio::spawn(/* in the background */ async move { job.walk().await });",
      "}",
      "fn wait(stop: Stop) -> KennelResult<()> {",
      "    tokio::select! { _ = stop => return Ok(()), }",
      "    Ok(())",
      "}",
      "pub struct Kennel;",
      "impl Kennel { fn open() -> Self { Kennel } }",
      "impl Pick for Option<u8> { fn pick(self) -> Self { None } }",
      "trait Pick { fn pick(self) -> Self; fn again(self) -> Self { self } }",
      "fn adopt(found: Maybe<u8>) -> KennelResult<u8> {",
      "    match found {",
      "        Some(id) if lookup(id)? > 0 => Ok(id),",
      "        _ => Err(Problem),",
      "    }",
      "}",
    ),
    "src/problem.rs": lines(
      "pub struct Problem;",
      "pub type KennelResult<T> = Result<T, Problem>;",
    ),
  });
});

afterAll(() => {
  at.remove();
});

function pathsOf(name: string): { fn: RustNode; read: RustBodyPaths } {
  const fn = at.node("src/lib.rs", `fn ${name}(`, "function_item");
  const reading = bodyReadingIn(
    { db: at.db, read: at.read },
    at.path("src/lib.rs"),
  );
  return { fn, read: rustBodyPaths(fn, reading ?? NO_NAMES) };
}

function outcomes(name: string): string[] {
  return pathsOf(name).read.exits.map(
    (one) => `${one.exit.kind} ${one.exit.node.text}: ${one.outcome}`,
  );
}

describe("an exit's outcome", () => {
  it("reads Err, Ok and a ? through an alias of Result declared in another module", () => {
    expect(pathsOf("fetch").read.family).toBe("result");
    expect(outcomes("fetch")).toEqual([
      "return return Err(Problem): fails",
      "return return Result::Err(Problem): fails",
      "try lookup(id)?: fails",
      "return return compute(row): unsettled",
      "return Ok(row): succeeds",
    ]);
  });

  it("reads None as failing through an alias of Option", () => {
    expect(pathsOf("first").read.family).toBe("option");
    expect(outcomes("first")).toEqual([
      "return return None: fails",
      "return Some(*id): succeeds",
    ]);
  });

  it("succeeds for every return of a type the project declares, and a panic is no return", () => {
    expect(pathsOf("reply").read.family).toBe("other");
    expect(outcomes("reply")).toEqual([
      'panic panic!("not ready"): null',
      "return Reply: succeeds",
    ]);
  });

  it("reads a project variant called Err as no failure", () => {
    expect(outcomes("answer")).toEqual(["return Err(3): succeeds"]);
  });

  it("reads () and ! as unit, a primitive as other, and a value in parentheses", () => {
    expect(pathsOf("quit").read.family).toBe("unit");
    expect(pathsOf("count").read.family).toBe("other");
    expect(outcomes("count")).toEqual(["return 3: succeeds"]);
    expect(outcomes("wrapped")).toEqual([
      "return return (Err(Problem)): fails",
      "return Ok(id): succeeds",
    ]);
  });

  it("reads a variant after a block comment, and one written with its types", () => {
    expect(outcomes("noted")).toEqual([
      "return return (/* none left */ Err(Problem)): fails",
      "return Ok::<u8, Problem>(id): succeeds",
    ]);
  });

  it("reads Self as the type of the impl block, and as unknown in a trait", () => {
    expect(pathsOf("open").read.family).toBe("other");
    expect(pathsOf("pick").read.family).toBe("option");
    expect(outcomes("pick")).toEqual(["return None: fails"]);
    expect(pathsOf("again").read.family).toBe("unknown");
  });

  it("leaves a value unsettled when the return type is a trait", () => {
    expect(pathsOf("speak").read.family).toBe("unknown");
    expect(outcomes("speak")).toEqual([
      "return Ok(Bark): succeeds",
      "return Quiet: unsettled",
    ]);
  });

  it("reads nothing as a variant without the facts", () => {
    const fn = at.node("src/lib.rs", "fn first(", "function_item");
    expect(rustBodyPaths(fn, NO_NAMES).exits.map((one) => one.outcome)).toEqual(
      ["unsettled", "unsettled"],
    );
  });
});

describe("the paths to each exit", () => {
  it("are the conditions the engine works out", () => {
    const { read } = pathsOf("first");
    expect(read.degraded).toBe(null);
    expect(
      read.exits.map((one) =>
        one.paths.map((path) =>
          path.map((step) => `${step.polarity} ${step.sourceText}`),
        ),
      ),
    ).toEqual([
      [["positive !(ids.first() matches Some(id))"]],
      [["negative !(ids.first() matches Some(id))"]],
    ]);
  });

  it("are not read when a macro's arguments hide a ?", () => {
    const { read } = pathsOf("shout");
    expect(read.degraded).toBe("a ? or a jump in a macro's arguments");
    expect(read.exits[0]?.paths).toEqual([
      [
        expect.objectContaining({
          sourceText:
            "unmodeled control flow (a ? or a jump in a macro's arguments)",
        }),
      ],
    ]);
  });

  it("are not read when a macro's arguments hide a return", () => {
    expect(pathsOf("wait").read.degraded).toBe(
      "a ? or a jump in a macro's arguments",
    );
  });

  it("are not read when a guard has a ?, which is still a failing exit", () => {
    const { read } = pathsOf("adopt");
    expect(read.degraded).toBe("a ? or a jump in a match guard");
    expect(outcomes("adopt")).toEqual([
      "try lookup(id)?: fails",
      "return Ok(id): succeeds",
      "return Err(Problem): fails",
    ]);
  });

  it("run off the end of a function that returns ()", () => {
    const { read } = pathsOf("start");
    expect(read.exits).toEqual([]);
    expect(read.fallthrough).toEqual([[]]);
  });
});

describe("the tasks a function starts", () => {
  it("are the calls of tokio's and std's spawn, and not a project function called spawn", () => {
    const { read } = pathsOf("start");
    expect(
      read.spawned.map((one) => [one.call.text, one.task?.type ?? null]),
    ).toEqual([
      ["tokio::spawn(async move { job.run().await })", "async_block"],
      ["std::thread::spawn(|| crunch())", "closure_expression"],
    ]);
    const inside = at.node("src/lib.rs", "job.run()", "call_expression");
    const outside = at.node("src/lib.rs", "job.total()", "call_expression");
    expect(spawnedCallAt(inside, read.spawned)?.task?.type).toBe("async_block");
    expect(spawnedCallAt(outside, read.spawned)).toBe(null);
  });

  it("are found after a block comment", () => {
    expect(
      pathsOf("launch").read.spawned.map((one) => one.task?.type ?? null),
    ).toEqual(["async_block"]);
  });

  it("lists each unwrap the paths leave out", () => {
    expect(pathsOf("start").read.unwraps.map((one) => one.text)).toEqual([
      "job.total().unwrap()",
    ]);
  });
});

describe("the reading of a file", () => {
  it("is null for a file the run did not read", () => {
    expect(
      bodyReadingIn({ db: at.db, read: at.read }, at.path("src/other.rs")),
    ).toBe(null);
  });
});
