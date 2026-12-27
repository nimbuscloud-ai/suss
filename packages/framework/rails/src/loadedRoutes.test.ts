/** The routes in files that Rails code loads without a line that says which. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { preloadRubyGrammar } from "@suss/adapter-ruby";
import { RunReads } from "@suss/extractor";

import { railsFramework } from "./index.js";

import type { ControllerActions } from "@suss/adapter-ruby";

let root: string;

beforeAll(async () => {
  await preloadRubyGrammar();
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rails-loaded-routes-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const LINES = (name: string): string => `get "/${name}", to: "${name}#index"\n`;

const DRAWS = (name: string): string =>
  `Rails.application.routes.draw do\n  ${LINES(name)}end\n`;

function read(files: Record<string, string>): ControllerActions {
  for (const [name, text] of Object.entries(files)) {
    const at = path.join(root, "config", name);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, text);
  }
  const [pattern] = railsFramework({ configDirectory: root }).discovery;
  if (pattern?.type !== "controllerActions") {
    throw new Error("The pack has no pattern for controllers.");
  }
  return pattern;
}

/** The paths of an app whose routes file has these lines in its `draw` block. */
function pathsWith(
  lines: string,
  files: Record<string, string>,
): readonly string[] {
  const pattern = read({
    "routes.rb": `Rails.application.routes.draw do\n${lines}\nend\n`,
    ...files,
  });
  expect(pattern.routedElsewhere?.()).toEqual([]);
  return pattern.declaredRoutes?.().map((one) => one.path) ?? [];
}

describe("files the routes file loads in its draw block", () => {
  it.each([
    [
      "instance_eval in the block of a glob",
      `Dir.glob(Rails.root.join("config/routes/*.rb")) { |f| instance_eval File.read(f), f }`,
    ],
    [
      "eval of a Pathname's own text",
      `Rails.root.glob("config/routes/*.rb").each { |f| eval(f.read) }`,
    ],
    [
      "draw with the file's name",
      `Dir[Rails.root.join("config/routes/*.rb")].each { |f| draw(File.basename(f, ".rb")) }`,
    ],
    [
      "draw with the file's name as a symbol",
      `Dir[Rails.root.join("config/routes/*.rb")].each do |f|
         draw File.basename(f, ".rb").to_sym
       end`,
    ],
    [
      "a pattern added to Rails.root",
      `Dir[Rails.root + "config/routes/*.rb"].each { |f| instance_eval(File.read(f)) }`,
    ],
    [
      "two listings added up",
      `(Dir["config/routes/a*.rb"] + Dir["config/routes/b*.rb"]).each { |f| instance_eval(File.read(f)) }`,
    ],
    [
      "a written list of names",
      `%w[a b].each { |n| instance_eval(File.read(Rails.root.join("config/routes/#{n}.rb"))) }`,
    ],
  ])("reads each file's routes for %s", (_form, lines) => {
    expect(
      pathsWith(lines, {
        "routes/a.rb": LINES("a"),
        "routes/b.rb": LINES("b"),
      }),
    ).toEqual(["/a", "/b"]);
  });

  it("puts them under the scope the loop is in", () => {
    expect(
      pathsWith(
        `scope "/v1" do
           Dir[Rails.root.join("config/routes/*.rb")].each { |f| instance_eval(File.read(f)) }
         end`,
        { "routes/a.rb": LINES("a") },
      ),
    ).toEqual(["/v1/a"]);
  });

  it("goes through a folder for each item of a loop around it", () => {
    expect(
      pathsWith(
        `%w[admin shop].each do |area|
           namespace area do
             Dir[Rails.root.join("config/routes", area, "*.rb")].each { |f| instance_eval(File.read(f)) }
           end
         end`,
        { "routes/admin/a.rb": LINES("a"), "routes/shop/b.rb": LINES("b") },
      ),
    ).toEqual(["/admin/a", "/shop/b"]);
  });

  it("leaves out a file that a condition passes over", () => {
    expect(
      pathsWith(
        `Dir[File.join(__dir__, "routes", "**", "*.rb")].sort.each do |f|
           next if File.basename(f).start_with?("_")
           instance_eval(File.read(f))
         end`,
        {
          "routes/a.rb": LINES("a"),
          "routes/_draft.rb": LINES("draft"),
          "routes/deep/c.rb": LINES("c"),
        },
      ),
    ).toEqual(["/a", "/c"]);
  });
});

describe("files the routes file loads outside its draw block", () => {
  const OWN = `Rails.application.routes.draw do\n  get "/health", to: "health#show"\nend\n`;

  it.each([
    `Dir[Rails.root.join("config/routes/*.rb")].each { |f| load f }`,
    `Dir["#{Rails.root}/config/routes/*.rb"].each(&method(:load))`,
    `Dir.glob("config/routes/*.rb").each { |f| load(f) }`,
    `for f in Dir[Rails.root.join("config/routes/*.rb")]\n  load f\nend`,
  ])("reads each file's own draw block for %s", (loop) => {
    const pattern = read({
      "routes.rb": `${loop}\n${OWN}`,
      "routes/a.rb": DRAWS("a"),
    });
    expect(
      pattern
        .declaredRoutes?.()
        .map((one) => one.path)
        .sort(),
    ).toEqual(["/a", "/health"]);
    expect(pattern.routedElsewhere?.()).toEqual([]);
  });
});

describe("files the configuration adds to the routes files", () => {
  const files = {
    "routes.rb": DRAWS("own"),
    "more/a.rb": DRAWS("a"),
    "more/b.rb": DRAWS("b"),
  };

  it.each([
    `config.paths["config/routes.rb"] << "config/more/a.rb" << "config/more/b.rb"`,
    `config.paths["config/routes.rb"].push("config/more/a.rb", "config/more/b.rb")`,
    `config.paths["config/routes.rb"].concat(Dir[Rails.root.join("config/more/*.rb")])`,
    `Dir[Rails.root.join("config/more/*.rb")].each { |f| config.paths["config/routes.rb"] << f }`,
  ])("reads them for %s", (line) => {
    const pattern = read({ ...files, "application.rb": line });
    expect(
      pattern
        .declaredRoutes?.()
        .map((one) => one.path)
        .sort(),
    ).toEqual(["/a", "/b", "/own"]);
    expect(pattern.routedElsewhere?.()).toEqual([]);
  });

  it.each([
    `config.paths["config/routes.rb"].unshift(*Dir[Rails.root.join("config/more/*.rb")])`,
    `config.paths["config/routes.rb"] << ENV["MORE_ROUTES"]`,
    `config.paths["config/routes.rb"] << "config/more/gone.rb"`,
  ])("counts any path as served there for %s", (line) => {
    const pattern = read({ ...files, "application.rb": line });
    expect(pattern.declaredRoutes?.().map((one) => one.path)).toEqual(["/own"]);
    expect(pattern.routedElsewhere?.()).toEqual([
      expect.objectContaining({
        by: "unread",
        written: "config.paths: routes files",
        routerUnread: true,
      }),
    ]);
  });
});

describe("a folder that can't be read", () => {
  it.each([
    [
      "comes from the environment",
      `Dir[File.join(ENV["ROUTES"], "*.rb")].each { |f| instance_eval(File.read(f)) }`,
    ],
    [
      "isn't there",
      `Dir[Rails.root.join("config/gone/*.rb")].each { |f| instance_eval(File.read(f)) }`,
    ],
    [
      "is outside the app",
      `Dir[Rails.root.join("../*.rb")].each { |f| instance_eval(File.read(f)) }`,
    ],
    [
      "is outside the app, with the path written out",
      `instance_eval(File.read("/elsewhere/routes.rb"))`,
    ],
  ])("counts as routes under the scope around it when it %s", (_why, loop) => {
    const pattern = read({
      "routes.rb": `Rails.application.routes.draw do\n  get "/health", to: "health#show"\n  scope "/v1" do\n    ${loop}\n  end\nend\n`,
    });
    expect(pattern.declaredRoutes?.().map((one) => one.path)).toEqual([
      "/health",
    ]);
    expect(pattern.routedElsewhere?.()).toEqual([
      expect.objectContaining({
        by: "unread",
        path: "/v1/{path*}",
        routerUnread: true,
      }),
    ]);
  });
});

it("lists a routes file with a loop that suss throws on, and counts any path as served", () => {
  const listing = vi
    .spyOn(RunReads.prototype, "listUpTo")
    .mockImplementation(() => {
      throw new RangeError("Maximum call stack size exceeded");
    });
  const pattern = read({
    "routes.rb": `Rails.application.routes.draw do
      Dir[Rails.root.join("config/routes/*.rb")].each { |f| instance_eval(File.read(f)) }
    end`,
    "routes/a.rb": LINES("a"),
  });
  try {
    expect(pattern.routedElsewhere?.()).toEqual([
      expect.objectContaining({ by: "unread", routerUnread: true }),
    ]);
  } finally {
    listing.mockRestore();
  }

  expect(pattern.routingReads?.().functionsUnread).toEqual([
    expect.objectContaining({
      file: path.join(root, "config/routes.rb"),
      message: "Maximum call stack size exceeded",
    }),
  ]);
});

it("says which folders and files the routing read, for the next run to compare", () => {
  const pattern = read({
    "routes.rb": `Rails.application.routes.draw do
      Dir[Rails.root.join("config/routes/*.rb")].each { |f| instance_eval(File.read(f)) }
    end`,
    "routes/a.rb": LINES("a"),
  });
  pattern.declaredRoutes?.();
  const reads = pattern.routingReads?.();
  expect([...(reads?.listings.keys() ?? [])]).toEqual([
    path.join(root, "config/routes/*"),
  ]);
  expect([...(reads?.files ?? [])]).toEqual([
    path.join(root, "config/routes/a.rb"),
  ]);
});
