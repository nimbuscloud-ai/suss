import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { filesOnlyTestsRun, importedFilesByFile } from "./fileImports.js";

const shorter = (file: string): string => file.replace("/repo/", "");

describe("importedFilesByFile", () => {
  it("lists every file each file imports, both spelled the way the caller shows paths", () => {
    const db = new Database();
    db.add("importsFile", ["/repo/jobs/report.py", "/repo/models/orders.py"]);
    db.add("importsFile", ["/repo/jobs/report.py", "/repo/models/accounts.py"]);
    db.add("importsFile", ["/repo/models/orders.py", "/repo/db.py"]);

    expect(importedFilesByFile(db, shorter)).toEqual(
      new Map([
        ["jobs/report.py", ["models/orders.py", "models/accounts.py"]],
        ["models/orders.py", ["db.py"]],
      ]),
    );
  });

  it("skips a row whose columns are not both paths", () => {
    const db = new Database();
    db.add("importsFile", ["/repo/jobs/report.py", 3]);

    expect(importedFilesByFile(db, shorter)).toEqual(new Map());
  });
});

describe("filesOnlyTestsRun", () => {
  const isTest = (file: string): boolean => file.startsWith("tests/");
  const onlyTests = (
    files: readonly string[],
    imports: readonly (readonly [string, string])[],
  ): string[] => {
    const db = new Database();
    for (const [from, to] of imports) {
      db.add("importsFile", [from, to]);
    }
    return [...filesOnlyTestsRun(db, files, isTest)];
  };

  it("lists a test file, and a helper only tests import", () => {
    expect(
      onlyTests(
        ["app/main.py", "tests/apps.py", "tests/test_orders.py"],
        [
          ["tests/test_orders.py", "tests/apps.py"],
          ["tests/test_orders.py", "app/main.py"],
        ],
      ),
    ).toEqual(["tests/apps.py", "tests/test_orders.py"]);
  });

  it("leaves out a helper production imports, directly or through another helper", () => {
    expect(
      onlyTests(
        ["app/main.py", "tests/apps.py", "tests/parts.py", "tests/test_a.py"],
        [
          ["app/main.py", "tests/apps.py"],
          ["tests/apps.py", "tests/parts.py"],
          ["tests/parts.py", "tests/apps.py"],
          ["tests/test_a.py", "tests/apps.py"],
        ],
      ),
    ).toEqual(["tests/test_a.py"]);
  });

  it("lists nothing for a run with no test file", () => {
    expect(onlyTests(["app/main.py"], [])).toEqual([]);
  });
});
