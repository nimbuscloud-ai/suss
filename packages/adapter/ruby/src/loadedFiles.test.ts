import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RunReads } from "@suss/extractor";
import { folderFilesFrom } from "@suss/recognize/ops";

import { preloadRubyGrammar } from "./parser.js";
import { filesAddedInFile, moduleOpsForFile } from "./project.js";

import type { FolderSetting } from "./values/folderRows.js";

let root = "";

beforeAll(async () => {
  await preloadRubyGrammar();
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "loaded-files-")),
  );
  fs.mkdirSync(path.join(root, "parts"));
  for (const name of ["_draft", "orders", "users"]) {
    fs.writeFileSync(path.join(root, "parts", `${name}.rb`), "");
  }
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function settingFor(): FolderSetting {
  return {
    files: folderFilesFrom({ root, reads: new RunReads() }),
    startsIn: root,
    folders: {},
    runsByName: new Map([["draw", path.join(root, "parts")]]),
    noteUnread: ({ message }) => {
      throw new Error(message);
    },
  };
}

function write(source: string): string {
  const file = path.join(root, "app.rb");
  fs.writeFileSync(file, source);
  return file;
}

/** The files that the code loads, by their names in `parts`, or null when suss can't read which. */
function loadedBy(
  source: string,
  bound: Readonly<Record<string, string>> = {},
): (string | null)[] {
  return moduleOpsForFile(write(source), settingFor())
    .calls("file")
    .flatMap((call): readonly (string | null)[] => {
      const run = call.filesRun?.(new Map(Object.entries(bound))) ?? null;
      return run === null ? [] : (run.files ?? [null]);
    })
    .map((file) => (file === null ? null : path.basename(file, ".rb")));
}

const NAMES = '["orders", "users"]';
const PARTS = 'Dir["parts/*.rb"]';
const ALL = ["_draft", "orders", "users"];
const BOTH = ["orders", "users"];

describe("the files Ruby code loads in a loop", () => {
  it.each([
    [`${PARTS}.each { |f| load f }`, ALL],
    [`${PARTS}.each(&method(:load))`, ALL],
    [`${PARTS}.each(&method("load"))`, ALL],
    [`for f in ${PARTS}\n  Kernel.load f\nend`, ALL],
    [`Dir.glob("parts/o*.rb") { |f| load f }`, ["orders"]],
    [`Dir.each_child("parts") { |f| load "parts/" + f }`, ALL],
    [`${NAMES}.each { |n| require "./parts/#{n}" }`, BOTH],
    [`${NAMES}.each { |n| require_relative "parts/#{n}" }`, BOTH],
    [`${NAMES}.each { |n| draw(n) }`, BOTH],
    [`${NAMES}.each { |n| eval(File.read("parts/#{n}.rb")) }`, BOTH],
    [`[["orders", "/a"], ["users", "/b"]].each { |n, at| draw(n) }`, BOTH],
    [`[["/a", "orders"]].each { |at, n| draw(n) }`, ["orders"]],
    [`[["/a", ["x", "orders"]]].each { |at, (x, n)| draw(n) }`, ["orders"]],
    [`for at, n in [["/a", "orders"]]\n  draw(n)\nend`, ["orders"]],
    [`${NAMES}.each_with_index { |n, i| draw(n) if i == 1 }`, ["users"]],
  ])("finds them for %s", (source, files) => {
    expect(loadedBy(source)).toEqual(files);
  });

  it.each([
    [`next if n == "orders"\n  draw(n)`, ["users"]],
    [`next unless n == "orders"\n  draw(n)`, ["orders"]],
    [`draw(n) if n == "orders"`, ["orders"]],
    [`draw(n) unless n == "orders"`, ["users"]],
    [`if n == "orders"\n    draw(n)\n  end`, ["orders"]],
    [`unless n == "orders"\n    draw(n)\n  end`, ["users"]],
    [`if n == "orders"\n    puts n\n  else\n    draw(n)\n  end`, ["users"]],
    [
      `if n == "x"\n    puts n\n  elsif n == "users"\n    draw(n)\n  end`,
      ["users"],
    ],
    [`n == "orders" ? draw(n) : puts(n)`, ["orders"]],
  ])("leaves out the ones a condition skips in `%s`", (body, files) => {
    expect(loadedBy(`${NAMES}.each do |n|\n  ${body}\nend`)).toEqual(files);
  });

  it.each([
    `ENV["FILES"].split.each { |f| load f }`,
    `[["a", "b", "orders"]].each { |first, *rest, last| draw(last) }`,
    `for first, *rest in [["a", "orders"]]\n  draw(rest)\nend`,
    "names.sort_by { |n| draw(n) }",
  ])("can't tell which ones for %s", (source) => {
    expect(loadedBy(source)).toEqual([null]);
  });

  it.each([
    `require "json"`,
    `gems.each { |g| require "active_#{g}" }`,
    "app.load(file)",
    `${PARTS}.each(&:upcase)`,
  ])("finds no file of the app for %s", (source) => {
    expect(loadedBy(source).filter((one) => one !== null)).toEqual([]);
  });

  it("gives the files for the value that a loop's name has now", () => {
    const source = `${NAMES}.each { |n| draw(n) }`;
    expect(loadedBy(source, { n: "users" })).toEqual(["users"]);
  });
});

describe("the files Ruby code adds to a list with a name", () => {
  const LIST = { of: "paths", name: "main.rb" };
  const addedBy = (source: string): readonly string[] | null =>
    filesAddedInFile(write(source), LIST, settingFor())?.map((file) =>
      path.basename(file, ".rb"),
    ) ?? null;

  it.each([
    [`paths["main.rb"] << "parts/orders.rb" << "parts/users.rb"`, BOTH],
    [`paths["main.rb"].push("parts/orders.rb")`, ["orders"]],
    [`paths["main.rb"].concat(Dir["parts/[a-z]*.rb"])`, BOTH],
    [`paths["main.rb"].push(*Dir["parts/u*.rb"])`, ["users"]],
    [`${NAMES}.each { |n| app.paths["main.rb"] << "parts/#{n}.rb" }`, BOTH],
    [`other["main.rb"] << "parts/orders.rb"\nputs "main.rb"`, []],
  ])("finds them for %s", (source, files) => {
    expect(addedBy(source)).toEqual(files);
  });

  it.each([
    `paths["main.rb"] << ENV["FILE"]`,
    `paths["main.rb"].unshift("parts/orders.rb")`,
    `paths["main.rb"] << "parts/orders.rb" << ENV["FILE"]`,
    `paths["main.rb"] = ["parts/orders.rb"]`,
    `paths["main.rb"].push("parts/orders.rb").freeze`,
    `paths.add "main.rb", with: "parts/orders.rb"`,
  ])("can't tell which ones for %s", (source) => {
    expect(addedBy(source)).toBeNull();
  });
});
