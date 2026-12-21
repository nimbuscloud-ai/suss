import { afterEach, describe, expect, it } from "vitest";

import { lines, rustFixture } from "./rustProject.js";

import type { RustFixture } from "./rustProject.js";

let fixture: RustFixture | null = null;

afterEach(() => {
  fixture?.remove();
  fixture = null;
});

describe("rustFixture", () => {
  it("says which node or read a test asked for when the project has none", async () => {
    fixture = await rustFixture({
      "src/main.rs": lines("fn main() { run(); }", "fn run() {}"),
    });
    const app = fixture;
    expect(() => app.node("src/main.rs", "walk", "identifier")).toThrow(
      "no identifier starts at walk in src/main.rs",
    );
    expect(() => app.readAt("src/main.rs", "run() {}", "identifier")).toThrow(
      "no read of run() {} in src/main.rs",
    );
  });
});
