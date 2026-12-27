import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import { RunReads } from "@suss/extractor";
import { folderFilesFrom } from "@suss/recognize/ops";
import { constantOf, itemsOf, literalOf } from "@suss/values";

import { children, field } from "../ast.js";
import { loadReaderOf } from "../loadedFiles.js";
import { parseRuby } from "../parser.js";

import type { Value } from "@suss/values";

const FILES = [
  "config/routes.rb",
  "config/routes/admin/audit.rb",
  "config/routes/orders.rb",
  "config/routes/users.rb",
];

let root = "";

beforeAll(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "folder-values-")),
  );
  for (const file of FILES) {
    fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), "");
  }
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

type Plain = string | number | boolean | null | Plain[];

/** A value as JSON writes it, with ROOT for the app's folder, and "unread" for one suss can't tell. */
function plain(value: Value): Plain {
  const items = itemsOf(value);
  if (items !== null) {
    return items.map(plain);
  }

  const known = literalOf(value) ?? constantOf(value);
  return typeof known === "string"
    ? known.replace(root, "ROOT")
    : ((known as Plain | undefined) ?? "unread");
}

/** What an expression in `config/routes.rb` comes to. */
async function read(expression: string): Promise<Plain> {
  const { rootNode } = await parseRuby(`subject = ${expression}\n`);
  const written = field(children(rootNode)[0] ?? rootNode, "right");
  if (written === null) {
    throw new Error(`no value in ${expression}`);
  }

  const reader = loadReaderOf(
    new Database(),
    path.join(root, "config/routes.rb"),
    {
      files: folderFilesFrom({ root, reads: new RunReads() }),
      startsIn: root,
      folders: { "Rails.root": root },
      noteUnread: ({ message }) => {
        throw new Error(message);
      },
    },
  );
  return plain(reader.read(written, new Map()));
}

/** Each expression with what Ruby gives for it, when `config/routes.rb` runs it in the app's folder. */
const AS_RUBY: readonly (readonly [string, Plain])[] = [
  [`File.basename("routes/orders.rb")`, "orders.rb"],
  [`File.basename("routes/orders.rb", ".rb")`, "orders"],
  [`File.basename("routes/orders.rb", ".*")`, "orders"],
  [`File.basename("routes/.rb", ".rb")`, ".rb"],
  [`File.dirname("routes/orders.rb")`, "routes"],
  [`File.extname("routes/orders.rb")`, ".rb"],
  [`File.file?("config/routes/orders.rb")`, true],
  [`File.file?("config/routes")`, false],
  [`File.directory?("config/routes")`, true],
  [`File.exist?("config/gone.rb")`, false],
  [`File.expand_path("config/routes")`, "ROOT/config/routes"],
  [`File.expand_path("routes", "config")`, "ROOT/config/routes"],
  [`File.expand_path("../routes", __FILE__)`, "ROOT/config/routes"],
  [`File.join("config", "/routes", ["orders.rb"])`, "config/routes/orders.rb"],
  [`File.join(__dir__, "routes")`, "ROOT/config/routes"],
  [`Rails.root.join("config", "routes").to_s`, "ROOT/config/routes"],
  [`(Rails.root + "config/routes").to_s`, "ROOT/config/routes"],
  [`Rails.root.to_s + "/config/routes"`, "ROOT/config/routes"],
  [`Pathname("config").join("routes").to_s`, "config/routes"],
  [`Pathname.new("config/routes").parent.to_path`, "config"],
  [`Pathname.new("config/routes/orders.rb").basename(".rb").to_s`, "orders"],
  [
    `Dir["config/routes/*.rb"].sort`,
    ["config/routes/orders.rb", "config/routes/users.rb"],
  ],
  [
    `Dir.glob("*.rb", base: "config/routes").sort.reverse`,
    ["users.rb", "orders.rb"],
  ],
  [
    `Dir.glob(["config/routes/o*.rb", "config/routes/u*.rb"]).map { |f| File.basename(f, ".rb") }`,
    ["orders", "users"],
  ],
  [`Dir.children("config/routes").sort`, ["admin", "orders.rb", "users.rb"]],
  [
    `Dir.entries("config/routes").sort`,
    [".", "..", "admin", "orders.rb", "users.rb"],
  ],
  [
    `Rails.root.join("config/routes").children.map { |f| f.to_s }.sort`,
    [
      "ROOT/config/routes/admin",
      "ROOT/config/routes/orders.rb",
      "ROOT/config/routes/users.rb",
    ],
  ],
  [
    `Rails.root.glob("config/routes/**/a*.rb").collect { |f| f.to_s }`,
    ["ROOT/config/routes/admin/audit.rb"],
  ],
  [
    `Pathname.glob("config/routes/u*.rb").map { |f| f.to_s }`,
    ["config/routes/users.rb"],
  ],
  [`"orders.rb".end_with?(".erb", ".rb")`, true],
  [`"_draft.rb".start_with?("_")`, true],
  [`"orders.rb".include?("der")`, true],
  [`"orders.rb".delete_suffix(".rb")`, "orders"],
  [`"orders.rb".delete_suffix(".*")`, "orders.rb"],
  [`"api_orders".delete_prefix("api_")`, "orders"],
  [`"orders".delete_prefix("api_")`, "orders"],
  [`"orders.rb".chomp(".rb")`, "orders"],
  [`"orders.rb".chomp(".erb")`, "orders.rb"],
  [`"a.rb.rb".sub(".rb", "")`, "a.rb"],
  [`"a.rb.rb".gsub(".rb", "")`, "a"],
  [`"a/b/c".split("/")`, ["a", "b", "c"]],
  [`"a//b//".split("/")`, ["a", "", "b"]],
  [`"a/b/c".split("/").first`, "a"],
  [`"a/b/c".split("/").last.to_sym`, "c"],
  [`["a", "b"].include?("b")`, true],
  [`["a", "b"].uniq.to_a.compact`, ["a", "b"]],
  [`["a", "_b"].select { |one| one.start_with?("_") }`, ["_b"]],
  [`["a", "_b"].filter { |one| one.start_with?("_") }`, ["_b"]],
  [`["a", "_b"].reject { |one| one.start_with?("_") }`, ["a"]],
  [`["a", "b"].flat_map { |one| [one, one + "2"] }`, ["a", "a2", "b", "b2"]],
  [`[["a", "/x"], ["b", "/y"]].map { |name, at| at + name }`, ["/xa", "/yb"]],
  [`[["a", ["b", "c"]]].map { |one, (two, three)| three }`, ["c"]],
  [`["a", "b"] + ["c"]`, ["a", "b", "c"]],
  [`["a", "b"] - ["b"]`, ["a"]],
];

describe("what code does with the names in a folder", () => {
  it.each(AS_RUBY)("reads %s as Ruby does", async (expression, comesTo) => {
    expect(await read(expression)).toEqual(comesTo);
  });

  it.each([
    `File.basename(ENV["GIVEN"])`,
    `File.basename("orders.rb", ENV["GIVEN"])`,
    `File.expand_path("routes", ENV["GIVEN"])`,
    `File.join("config", ENV["GIVEN"])`,
    `Rails.root.join(ENV["GIVEN"])`,
    `Rails.root.glob(ENV["GIVEN"])`,
    `Dir[ENV["GIVEN"]]`,
    `Dir.glob("*.rb", base: ENV["GIVEN"])`,
    `Dir.children(ENV["GIVEN"])`,
    `Dir.children("config/gone")`,
    `Rails.root.join("config/gone").children`,
    `"orders.rb".end_with?(ENV["GIVEN"])`,
    `"orders.rb".sub(ENV["GIVEN"], "")`,
    `"orders.rb".sub(/rb$/, "")`,
    `"a/b".split(ENV["GIVEN"])`,
    `[ENV["GIVEN"], "a"].sort`,
    `["a", "b"].first(1)`,
    `["a", "b"].last(1)`,
    `["a", "b"].include?(ENV["GIVEN"])`,
    `["a", "b"].select { |one| ENV[one] }`,
    `["a", "b"].flat_map { |one| ENV[one] }`,
    `[["a", "b", "c"]].map { |first, *rest, last| last }`,
    `[["a", "b", "c"]].map { |first, *rest| rest }`,
    `["a"] + ENV["GIVEN"]`,
    `["a"] - ENV["GIVEN"]`,
  ])("can't tell what %s comes to", async (expression) => {
    expect(await read(expression)).toBe("unread");
  });
});
