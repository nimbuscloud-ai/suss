import { afterEach, describe, expect, it } from "vitest";

import { lines, rustFixture } from "../__fixtures__/rustProject.js";

import type { RustFixture } from "../__fixtures__/rustProject.js";

let fixture: RustFixture | null = null;

async function project(source: string): Promise<RustFixture> {
  fixture = await rustFixture({ "src/main.rs": source });
  return fixture;
}

afterEach(() => {
  fixture?.remove();
  fixture = null;
});

const JOB = "struct Job { retries: u8, r#type: u8 }";

describe("a field written through a local", () => {
  it("is a store through the local, settled on the last of the writes that run in order", async () => {
    const app = await project(
      lines(
        JOB,
        "fn main() {",
        "    let mut job = Job { retries: 0, r#type: 0 };",
        "    job.retries = 3;",
        "    job.retries = 5;",
        "    job.r#type = 1;",
        "}",
      ),
    );
    const job = app.key("src/main.rs", "job = Job", "identifier");
    const at = (text: string) =>
      app.key("src/main.rs", text, "integer_literal");
    expect(app.rows("storesProperty", job)).toEqual([
      `retries ${at("3;")} unplaced`,
      `retries ${at("5;")} name`,
      `type ${at("1;")} name`,
    ]);
  });

  it("leaves every write unplaced when the field is read between them", async () => {
    const app = await project(
      lines(
        JOB,
        "fn show(_: u8) {}",
        "fn main() {",
        "    let mut job = Job { retries: 0, r#type: 0 };",
        "    job.retries = 3;",
        "    show(job.retries);",
        "    job.retries = 5;",
        "}",
      ),
    );
    const job = app.key("src/main.rs", "job = Job", "identifier");
    expect(
      app.rows("storesProperty", job).map((row) => row.split(" ").at(-1)),
    ).toEqual(["unplaced", "unplaced"]);
  });

  it("is unplaced through a parameter, a local a closure captures, or a static", async () => {
    const app = await project(
      lines(
        JOB,
        "static mut SHARED: Job = Job { retries: 0, r#type: 0 };",
        "fn reset(job: &mut Job) { job.retries = 0; }",
        "fn main() {",
        "    let mut kept = Job { retries: 0, r#type: 0 };",
        "    let mut bump = || kept.retries = 9;",
        "    bump();",
        "    unsafe { SHARED.retries = 4; }",
        "}",
      ),
    );
    expect(
      app.rows(
        "storesProperty",
        app.key("src/main.rs", "SHARED.retries", "identifier"),
      ),
    ).toEqual([
      `retries ${app.key("src/main.rs", "4;", "integer_literal")} unplaced`,
    ]);
    expect(
      app.rows(
        "storesProperty",
        app.key("src/main.rs", "job.retries", "identifier"),
      ),
    ).toEqual([
      `retries ${app.key("src/main.rs", "0; }", "integer_literal")} unplaced`,
    ]);
    expect(
      app.rows(
        "storesProperty",
        app.key("src/main.rs", "kept.retries", "identifier"),
      ),
    ).toEqual([
      `retries ${app.key("src/main.rs", "9;", "integer_literal")} unplaced`,
    ]);
    expect(
      app.rows(
        "storesProperty",
        app.key("src/main.rs", "kept = Job", "identifier"),
      ),
    ).toEqual([]);
  });
});

describe("a field a method writes through self", () => {
  it("is a store the method makes on its receiver", async () => {
    const app = await project(
      lines(
        JOB,
        "impl Job { fn reset(&mut self) { self.retries = 0; } }",
        "fn main() {}",
      ),
    );
    const reset = app.key("src/main.rs", "fn reset", "function_item");
    expect(app.rows("storesProperty", reset)).toEqual([
      `retries ${app.key("src/main.rs", "0; }", "integer_literal")} receiver`,
    ]);
  });
});

describe("an entry and a compound write", () => {
  it("states an entry written under a key, and a compound write as an assignment only", async () => {
    const app = await project(
      lines(
        JOB,
        "fn noop() {}",
        "fn register(slots: &mut [fn(); 4], at: usize, handler: fn(), job: &mut Job) {",
        "    slots[at] = handler;",
        "    job.retries += 1;",
        "}",
        "fn main() {}",
      ),
    );
    const slots = app.key("src/main.rs", "slots[at]", "identifier");
    const handler = app.key("src/main.rs", "handler;", "identifier");
    expect(app.rows("holdsUnderKey", slots)).toEqual([handler]);
    expect(
      app.rows(
        "assigns",
        app.key("src/main.rs", "slots[at]", "index_expression"),
      ),
    ).toEqual([handler]);
    expect(
      app.rows(
        "assigns",
        app.key("src/main.rs", "job.retries", "field_expression"),
      ),
    ).toEqual([app.key("src/main.rs", "1;", "integer_literal")]);
    expect(
      app.rows(
        "storesProperty",
        app.key("src/main.rs", "job.retries", "identifier"),
      ),
    ).toEqual([]);
  });
});
