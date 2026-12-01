import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { databasesDeclaredIn } from "./declaredDatabase.js";

describe("databasesDeclaredIn", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-declared-database-"));
    fs.mkdirSync(path.join(dir, ".git"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("finds the database behind a Go module's driver, by its module path", () => {
    expect(
      databasesDeclaredIn(dir, [
        { ecosystem: "go", name: "github.com/example/router", where: "go.mod" },
        { ecosystem: "go", name: "github.com/jackc/pgx/v5", where: "go.mod" },
      ]),
    ).toEqual([
      {
        storageSystem: "postgresql",
        from: "github.com/jackc/pgx/v5 in go.mod",
      },
    ]);
  });

  it("finds the database behind a crate", () => {
    expect(
      databasesDeclaredIn(dir, [
        { ecosystem: "crates", name: "rusqlite", where: "Cargo.toml" },
      ]),
    ).toEqual([{ storageSystem: "sqlite", from: "rusqlite in Cargo.toml" }]);
  });

  it("finds none for a crate whose features pick the database", () => {
    expect(
      databasesDeclaredIn(dir, [
        { ecosystem: "crates", name: "sqlx", where: "Cargo.toml" },
      ]),
    ).toEqual([]);
  });
});
