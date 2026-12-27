/**
 * Runs one caller of an environment program in Go or Rust and returns the
 * variables it read.
 *
 * Neither language lets a driver replace the environment the way the
 * TypeScript, Python and Ruby ones do, so this works from the values. The
 * program is compiled with a second start that prints what the caller returns.
 * It then runs with a variable set for every name its source could ask for,
 * and each value says which variable it came from. That also covers a library
 * such as `envy`, which copies the whole environment. It needs every caller to
 * return what it read, and all of them do.
 *
 * A variable that `option_env!` puts in at compile time isn't set until the
 * program runs, so it doesn't count as read.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { toSnakeCase } from "./helpers.js";

import type { CallerInvocation } from "./helpers.js";

export type CompiledLanguage = "go" | "rust";

const run = promisify(execFile);
const VALUE_OF = "value of ";
const rustTarget = path.join(os.tmpdir(), "suss-record-env-rust-target");

interface Driver {
  readonly file: string;
  readonly source: (copy: string, call: string) => string;
  readonly functionName: (caller: string) => string;
  /** Compiles the copy and returns the path of the program to run. */
  readonly compile: (copy: string) => Promise<string>;
}

const DRIVERS: Record<CompiledLanguage, Driver> = {
  go: {
    file: "record_test.go",
    source: (copy, call) =>
      [
        /^package \w+$/m.exec(
          fs.readFileSync(path.join(copy, "app.go"), "utf8"),
        )?.[0],
        'import ("fmt"; "testing")',
        `func TestRecord(t *testing.T) { fmt.Println(${call}) }`,
        "",
      ].join("\n"),
    functionName: (caller) => caller.charAt(0).toUpperCase() + caller.slice(1),
    compile: async (copy) => {
      const program = path.join(copy, "record.test");
      await run("go", ["test", "-c", "-o", program, "."], { cwd: copy });
      return program;
    },
  },
  rust: {
    file: "src/bin/record.rs",
    source: (copy, call) =>
      [
        fs.existsSync(path.join(copy, "src/lib.rs"))
          ? "use app as program;"
          : '#[path = "../main.rs"] mod program;',
        `fn main() { println!("{:?}", program::${call}); }`,
        "",
      ].join("\n"),
    functionName: toSnakeCase,
    compile: async (copy) => {
      await run(
        "cargo",
        ["build", "--quiet", "--bin", "record", "--target-dir", rustTarget],
        { cwd: copy },
      );
      return path.join(rustTarget, "debug", "record");
    },
  },
};

function sourceText(dir: string): string {
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(go|rs)$/.test(file))
    .map((file) => fs.readFileSync(path.join(dir, file), "utf8"))
    .join("\n");
}

/** Each word of the source in capitals, alone and after each word the source has in capitals. */
function possibleNames(text: string): Set<string> {
  const words = new Set(
    (text.match(/[A-Za-z][A-Za-z_]*/g) ?? []).map((word) => word.toUpperCase()),
  );
  const starts = new Set(text.match(/\b[A-Z][A-Z_]+/g) ?? []);
  const names = new Set(words);
  for (const start of starts) {
    for (const word of words) {
      names.add(`${start}${word}`);
      names.add(`${start}_${word}`);
    }
  }
  return names;
}

export async function invokeEnvCompiled(
  language: CompiledLanguage,
  dir: string,
  invocation: CallerInvocation,
): Promise<string[]> {
  const driver = DRIVERS[language];
  const args = (invocation.everyArg ?? invocation.args ?? [])
    .map((arg) => JSON.stringify(arg))
    .join(", ");
  const call = `${driver.functionName(invocation.caller)}(${args})`;
  const names = possibleNames(`${sourceText(dir)}\n${args}`);
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "suss-record-env-"));
  try {
    fs.cpSync(dir, copy, { recursive: true });
    const driverFile = path.join(copy, driver.file);
    fs.mkdirSync(path.dirname(driverFile), { recursive: true });
    fs.writeFileSync(driverFile, driver.source(copy, call));
    const { stdout } = await run(await driver.compile(copy), [], {
      cwd: copy,
      env: Object.fromEntries(
        [...names].map((name) => [name, `${VALUE_OF}${name}`]),
      ),
    });
    return [...stdout.matchAll(new RegExp(`${VALUE_OF}([A-Z_]+)`, "g"))].map(
      ([, name = ""]) => name,
    );
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}
