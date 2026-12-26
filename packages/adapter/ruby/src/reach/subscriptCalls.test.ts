/**
 * A subscript on an object of a class the project writes, which runs that
 * class's `[]`. On anything else `config["PORT"]` takes an entry out, and
 * a body that does that makes no call.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { railsTestPack } from "../__fixtures__/railsControllerPattern.js";
import { rspecTestPack } from "../__fixtures__/rspecPattern.js";
import { extractRubyProject, findRubyFiles } from "../project.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-ruby-subscripts-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function write(relPath: string, lines: string[]): void {
  const full = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${lines.join("\n")}\n`);
}

/** A class with a `[]` on its instances and another on itself, beside a subclass that writes neither. */
function writeSettings(): void {
  write("app/services/settings.rb", [
    "class Settings",
    "  def self.[](name)",
    '    ENV.fetch("CLASS_URL")',
    "  end",
    "",
    "  def [](name)",
    '    ENV.fetch("INSTANCE_URL")',
    "  end",
    "",
    "  def port",
    '    self["PORT"]',
    "  end",
    "",
    "  def []=(name, value)",
    "    store(name, value)",
    "  end",
    "end",
  ]);
  write("app/services/mail_settings.rb", [
    "class MailSettings < Settings",
    "end",
  ]);
}

function writeShow(body: string[]): void {
  write("app/controllers/pages_controller.rb", [
    "class PagesController < ApplicationController",
    "  def show(given)",
    ...body.map((line) => `    ${line}`),
    "  end",
    "end",
  ]);
}

async function extract(): Promise<BehavioralSummary[]> {
  const { summaries } = await extractRubyProject({
    files: findRubyFiles(tmpDir),
    packs: [
      railsTestPack({ root: path.join(tmpDir, "app", "controllers") }),
      rspecTestPack(),
    ],
    workspaceRoot: tmpDir,
  });
  return summaries;
}

type Invocation = Extract<Effect, { type: "invocation" }>;

function invocationsOf(
  summaries: BehavioralSummary[],
  wanted: (summary: BehavioralSummary) => boolean,
): Invocation[] {
  return summaries
    .filter(wanted)
    .flatMap((summary) => summary.transitions)
    .flatMap((transition) => transition.effects)
    .filter((effect): effect is Invocation => effect.type === "invocation");
}

/** The text of each subscript a unit reports as a call, beside the variables read by the method it links to. */
function subscriptsIn(
  summaries: BehavioralSummary[],
  name: string,
): Array<[string, unknown[]]> {
  return invocationsOf(summaries, (summary) => summary.identity.name === name)
    .filter(({ callee }) => callee.endsWith(".[]"))
    .map(({ callee, summary }) => [
      callee,
      variablesReadBy(summaries, summary ?? ""),
    ]);
}

function variablesReadBy(
  summaries: BehavioralSummary[],
  id: string,
): unknown[] {
  return summaries
    .filter((summary) => summary.identity.id === id)
    .flatMap((summary) => summary.transitions)
    .flatMap((transition) => transition.effects)
    .flatMap((effect) =>
      effect.type === "interaction" &&
      effect.interaction.class === "config-read"
        ? [effect.interaction.name]
        : [],
    );
}

const ON_INSTANCE = ["INSTANCE_URL"];
const ON_CLASS = ["CLASS_URL"];

describe("a subscript on an object of a project's class", () => {
  it.each([
    [
      "an instance in a local",
      ["config = Settings.new", 'render json: config["PORT"]'],
      [["config.[]", ON_INSTANCE]],
    ],
    [
      "an instance made on the spot",
      ['render json: Settings.new["PORT"]'],
      [["Settings.new.[]", ON_INSTANCE]],
    ],
    [
      "an instance of a class that inherits it",
      ["config = MailSettings.new", 'render json: config["PORT"]'],
      [["config.[]", ON_INSTANCE]],
    ],
    [
      "the class",
      ['render json: Settings["PORT"]'],
      [["Settings.[]", ON_CLASS]],
    ],
    [
      "both in one body",
      [
        "config = Settings.new",
        'render json: [config["PORT"], Settings["PORT"]]',
      ],
      [
        ["config.[]", ON_INSTANCE],
        ["Settings.[]", ON_CLASS],
      ],
    ],
  ])("calls the method on %s", async (_, body, links) => {
    writeSettings();
    writeShow(body);

    expect(subscriptsIn(await extract(), "show")).toEqual(links);
  });

  it("passes the key, and goes on to a call on the result", async () => {
    writeSettings();
    writeShow([
      "config = Settings.new",
      'render json: config["PORT"].presence || 80',
    ]);

    expect(
      invocationsOf(
        await extract(),
        (summary) => summary.identity.name === "show",
      )
        .filter(({ callee }) => callee.includes("config"))
        .map(({ callee, args }) => [callee, args]),
    ).toEqual([["config.[]", [{ kind: "string", value: "PORT" }]]]);
  });

  it("calls the method on self", async () => {
    writeSettings();
    writeShow(["render json: Settings.new.port"]);

    expect(subscriptsIn(await extract(), "port")).toEqual([
      ["self.[]", ON_INSTANCE],
    ]);
  });

  it("is a call in a test too", async () => {
    writeSettings();
    write("spec/services/settings_spec.rb", [
      "RSpec.describe Settings do",
      '  it "reads a variable" do',
      '    expect(Settings.new["PORT"]).to eq("80")',
      "  end",
      "end",
    ]);

    expect(
      invocationsOf(await extract(), (summary) => summary.kind === "test").map(
        ({ callee }) => callee,
      ),
    ).toContain("Settings.new.[]");
  });
});

describe("a subscript that takes an entry out", () => {
  it.each([
    ["a hash", ['ports = { "PORT" => 80 }', 'render json: ports["PORT"]']],
    ["a parameter nobody passes a class to", ['render json: given["PORT"]']],
    ["a library's object", ['render json: params["PORT"]']],
    [
      "a class without the method",
      ["one = Plain.new", 'render json: one["PORT"]'],
    ],
  ])("makes no call and leaves no gap on %s", async (_, body) => {
    writeSettings();
    write("app/services/plain.rb", ["class Plain", "end"]);
    writeShow(body);

    const summaries = await extract();
    expect(subscriptsIn(summaries, "show")).toEqual([]);
    const show = summaries.find(({ identity }) => identity.name === "show");
    expect(JSON.stringify(show?.gaps ?? [])).not.toContain(".[]");
  });

  it("makes no call where the source writes the entry", async () => {
    writeSettings();
    writeShow([
      "config = Settings.new",
      'config["PORT"] = 80',
      'config["HOST"], other = given',
      "render json: other",
    ]);

    expect(subscriptsIn(await extract(), "show")).toEqual([]);
  });
});
