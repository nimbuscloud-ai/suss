import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { railsTestPack } from "../__fixtures__/railsControllerPattern.js";
import { extractRubyProject, findRubyFiles } from "../project.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-ruby-links-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function write(relPath: string, lines: string[]): void {
  const full = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${lines.join("\n")}\n`);
}

/** A controller whose `show` runs `body`, with a private memoized `vault` and the methods in `more`. */
function writeLockers(body: string[], more: string[] = []): void {
  write("app/controllers/lockers_controller.rb", [
    "class LockersController < ApplicationController",
    "  def show(id, kind)",
    ...body.map((line) => `    ${line}`),
    "  end",
    "",
    "  private",
    "",
    "  def vault",
    '    @vault ||= Strongbox.open(ENV.fetch("STRONGBOX_URL"))',
    "  end",
    "",
    ...more.map((line) => `  ${line}`),
    "end",
  ]);
}

async function extract(): Promise<BehavioralSummary[]> {
  const { summaries } = await extractRubyProject({
    files: findRubyFiles(tmpDir),
    packs: [railsTestPack({ root: path.join(tmpDir, "app", "controllers") })],
    workspaceRoot: tmpDir,
  });
  return summaries;
}

type Invocation = Extract<Effect, { type: "invocation" }>;

function effectsOf(summary: BehavioralSummary | undefined): Effect[] {
  return (summary?.transitions ?? []).flatMap(
    (transition) => transition.effects,
  );
}

function named(
  summaries: BehavioralSummary[],
  name: string,
): BehavioralSummary | undefined {
  return summaries.find((summary) => summary.identity.name === name);
}

/** Each call a unit reports, as its text, its arguments and the method it runs. */
function callsIn(
  summaries: BehavioralSummary[],
  name = "show",
): Array<[string, unknown, string | undefined]> {
  return effectsOf(named(summaries, name))
    .filter((effect): effect is Invocation => effect.type === "invocation")
    .map((effect) => [
      effect.callee,
      effect.args,
      effect.summary?.split("::").at(-1),
    ]);
}

/** The text of each call a unit reports, beside the method it runs. */
function linksIn(
  summaries: BehavioralSummary[],
  name = "show",
): Array<[string, string | undefined]> {
  return callsIn(summaries, name).map(([callee, , target]) => [callee, target]);
}

function envReadsIn(summaries: BehavioralSummary[], name: string): unknown[] {
  return effectsOf(named(summaries, name)).flatMap((effect) =>
    effect.type === "interaction" && effect.interaction.class === "config-read"
      ? [effect.interaction.name]
      : [],
  );
}

const VAULT: [string, string] = ["vault", "LockersController.vault"];

describe("a method whose result another call is made on", () => {
  it.each([
    ["alone", ["vault.unlock(id)"]],
    ["with safe navigation", ["vault&.unlock(id)"]],
    ["at the start of a longer chain", ["vault.unlock(id).first(2)"]],
    [
      "in a chain over several lines",
      ["vault", "  .unlock(id)", "  .first(2)"],
    ],
    ["in a keyword argument", ["render json: vault.unlock(id)"]],
    ["in a positional argument", ["report(vault.unlock(id))"]],
    ["in a string template", ['report("locker #{vault.unlock(id)}")']],
    ["in a block", ["id.each { |one| vault.unlock(one) }"]],
    ["in a do block", ["id.each do |one|", "  vault.unlock(one)", "end"]],
    ["in a hash", ["report(locker: { open: vault.unlock(id) })"]],
    ["in an array", ["[vault.unlock(id)]"]],
    ["in a condition", ["report(id) if vault.unlocked?(id)"]],
    ["in a returned value", ["return vault.unlock(id)"]],
    ["in a double splat", ["report(**vault.unlock(id))"]],
    ["in a subscript", ["vault[id].unlock(id)"]],
  ])("is followed when the bare name is written %s", async (_, body) => {
    writeLockers(body);

    const summaries = await extract();
    expect(linksIn(summaries)).toContainEqual(VAULT);
    expect(envReadsIn(summaries, "vault")).toEqual(["STRONGBOX_URL"]);
  });

  it.each([
    ["parentheses", "vault().unlock(id)", "vault"],
    ["self", "self.vault.unlock(id)", "self.vault"],
    ["self and nothing after it", "self.vault", "self.vault"],
  ])("is followed when it is called with %s", async (_, line, callee) => {
    writeLockers([line]);

    expect(linksIn(await extract())).toContainEqual([
      callee,
      "LockersController.vault",
    ]);
  });

  it("is followed when the link has arguments, or builds the object", async () => {
    writeLockers(
      [
        "Strongbox.connect(:primary).unlock(id)",
        "Strongbox.new(:spare).unlock(id)",
        "vault_for(:primary).unlock(id)",
      ],
      ["def vault_for(name)", "  name", "end"],
    );
    write("app/models/strongbox.rb", [
      "class Strongbox",
      "  def self.connect(name)",
      "    name",
      "  end",
      "",
      "  def initialize(name)",
      "    @name = name",
      "  end",
      "end",
    ]);

    const links = linksIn(await extract());
    expect(links).toContainEqual(["Strongbox.connect", "Strongbox.connect"]);
    expect(links).toContainEqual(["Strongbox.new", "Strongbox.initialize"]);
    expect(links).toContainEqual(["vault_for", "LockersController.vault_for"]);
  });

  it("is left alone when a local has its name", async () => {
    writeLockers(["vault = Strongbox.local", "vault.unlock(id)"]);

    const summaries = await extract();
    expect(linksIn(summaries).map(([callee]) => callee)).not.toContain("vault");
    expect(named(summaries, "vault")).toBeUndefined();
  });
});

describe("a link a hash or send dispatches", () => {
  const SPARE = ["def spare", '  ENV.fetch("SPARE_URL")', "end"];

  it("is followed into the one method send is given", async () => {
    writeLockers(["send(:vault).unlock(id)"]);

    const summaries = await extract();
    expect(linksIn(summaries)).toContainEqual([
      "send",
      "LockersController.vault",
    ]);
    expect(envReadsIn(summaries, "vault")).toEqual(["STRONGBOX_URL"]);
  });

  /** The methods `show` may run through one call, and the gaps it has. */
  async function reachOf(body: string[]): Promise<unknown> {
    writeLockers(body, SPARE);
    const show = named(await extract(), "show");
    return effectsOf(show).flatMap((effect) =>
      effect.type === "invocation" ? (effect.possibleSummaries ?? []) : [],
    );
  }

  it.each([
    ["a name picked by a condition", "send(kind ? :vault : :spare)"],
    ["a local picked by a condition", "send(name)"],
    ["a name with an unknown part", 'send("#{kind}ault")'],
    ["an unknown name", "send(kind)"],
  ])("may run what the same send alone may run, for %s", async (_, call) => {
    const local = "name = kind ? :vault : :spare";

    const alone = await reachOf([local, call]);
    expect(alone).not.toEqual([]);
    expect(await reachOf([local, `${call}.unlock(id)`])).toEqual(alone);
  });

  it("is followed into each method a hash of names picks for send", async () => {
    const reach = await reachOf([
      "names = { main: :vault, spare: :spare }",
      "send(names[kind]).unlock(id)",
    ]);

    expect(reach).toEqual(
      expect.arrayContaining([
        expect.stringContaining("LockersController.vault"),
        expect.stringContaining("LockersController.spare"),
      ]),
    );
  });

  it("is followed into each entry of a hash of lambdas, as possible", async () => {
    writeLockers(
      [
        "openers = { main: -> { vault }, spare: -> { spare } }",
        "openers[kind].call.unlock(id)",
      ],
      SPARE,
    );

    const summaries = await extract();
    expect(envReadsIn(summaries, "vault")).toEqual(["STRONGBOX_URL"]);
    expect(envReadsIn(summaries, "spare")).toEqual(["SPARE_URL"]);
  });

  it.each([
    ["after it", ["send(:vault).unlock(id)", "send(:spare)"]],
    ["before it", ["send(:spare)", "send(:vault).unlock(id)"]],
    ["on its line", ["report(send(:spare), send(:vault).unlock(id))"]],
    ["that is unknown", ["send(:spare)", "send(kind).unlock(id)"]],
  ])("leaves another send %s running what it runs alone", async (_, body) => {
    const runs = async (lines: string[]) => {
      writeLockers(lines, SPARE);
      const summaries = await extract();
      return {
        spare: envReadsIn(summaries, "spare"),
        vault: named(summaries, "vault") !== undefined,
        targets: linksIn(summaries).filter(([callee]) => callee === "send"),
      };
    };

    const alone = await runs(["send(:spare)"]);
    const beside = await runs(body);
    expect(beside.spare).toEqual(alone.spare);
    expect(beside.targets).toEqual(expect.arrayContaining(alone.targets));
  });

  it("gets no gap when suss cannot tell what send is given", async () => {
    writeLockers(["send(kind).unlock(id)"]);

    const show = named(await extract(), "show");
    const inner = (show?.gaps ?? []).filter(
      (gap) => gap.type === "unfollowedCall" && gap.callee === "send",
    );
    expect(inner).toEqual([]);
  });
});

describe("a link that runs nothing in the project", () => {
  it("adds no call and no gap", async () => {
    writeLockers(["Strongbox.where(id: 1).limit(10).update(name: id)"]);

    const summaries = await extract();
    expect(linksIn(summaries).map(([callee]) => callee)).toEqual([
      "Strongbox.where(id: 1).limit(10).update",
    ]);
    expect(named(summaries, "show")?.gaps).toEqual([]);
  });

  it("comes off when a call with the same text is on the same line", async () => {
    writeLockers([
      "Strongbox.where(id: 1).update(spare: Strongbox.where(id: 2))",
    ]);

    const wheres = callsIn(await extract()).filter(
      ([callee]) => callee === "Strongbox.where",
    );
    expect(wheres.map(([, args]) => args)).toEqual([
      [{ kind: "keywords", fields: { id: { kind: "number", value: 2 } } }],
    ]);
  });

  it("comes off when the same two calls are written over several lines", async () => {
    writeLockers([
      "Strongbox",
      "  .where(id: 1).update(spare: Strongbox.where(id: 2))",
    ]);

    const wheres = callsIn(await extract()).filter(
      ([callee]) => callee.replace(/\s+/g, "") === "Strongbox.where",
    );
    expect(wheres.map(([, args]) => args)).toEqual([
      [{ kind: "keywords", fields: { id: { kind: "number", value: 2 } } }],
    ]);
  });

  it("comes off when it starts where the statement before it does", async () => {
    writeLockers(["Strongbox.where(id: 1); Strongbox.where(id: 2).update(id)"]);

    const wheres = callsIn(await extract()).filter(
      ([callee]) => callee === "Strongbox.where",
    );
    expect(wheres.map(([, args]) => args)).toEqual([
      [{ kind: "keywords", fields: { id: { kind: "number", value: 1 } } }],
    ]);
  });
});

describe("two calls with one text on one line", () => {
  const BOX = ["def box", "  @box ||= Strongbox.new", "end"];

  function writeStrongbox(): void {
    write("app/models/strongbox.rb", [
      "class Strongbox",
      "  def open",
      '    ENV.fetch("OPEN_URL")',
      "  end",
      "end",
    ]);
  }

  it("keeps each call the walk follows, and the one it cannot follow stays off", async () => {
    writeStrongbox();
    writeLockers(["a = box.open; b = kind.box.open", "report(a, b)"], BOX);

    const links = linksIn(await extract());
    expect(links).toContainEqual(["box", "LockersController.box"]);
    expect(links).toContainEqual(["box.open", "Strongbox.open"]);
    expect(links.map(([callee]) => callee)).not.toContain("kind.box.open");
    expect(links.map(([callee]) => callee)).not.toContain("kind.box");
  });

  it("keeps both when the walk follows both", async () => {
    writeStrongbox();
    writeLockers(["report(box.open); audit(box.open)"], BOX);

    const opens = linksIn(await extract()).filter(
      ([callee]) => callee === "box.open",
    );
    expect(opens.length).toBeGreaterThan(0);
    expect(opens.every(([, target]) => target === "Strongbox.open")).toBe(true);
  });

  it.each([
    ["first", "report(label.strip, label)"],
    ["last", "report(label, label.strip)"],
    ["in a guard", "report(id) if label && label.strip"],
  ])(
    "keeps a bare call once when a link of its name is %s on the line",
    async (_, line) => {
      writeLockers([line]);

      const labels = linksIn(await extract()).filter(
        ([callee]) => callee === "label",
      );
      expect(labels).toEqual([["label", undefined]]);
    },
  );

  it("adds no gap for a column a module reads on self", async () => {
    write("app/controllers/concerns/labelled.rb", [
      "module Labelled",
      "  def describe_label",
      "    self.title",
      "  end",
      "end",
    ]);
    write("app/controllers/lockers_controller.rb", [
      "class LockersController < ApplicationController",
      "  include Labelled",
      "",
      "  def show",
      "    report(describe_label)",
      "  end",
      "end",
    ]);

    const described = named(await extract(), "describe_label");
    expect(described).toBeDefined();
    expect(described?.gaps).toEqual([]);
    expect(linksIn([described as BehavioralSummary], "describe_label")).toEqual(
      [],
    );
  });

  it("adds no effect for an attribute read on self", async () => {
    writeLockers(["report(self.label)"], ["attr_reader :label"]);

    const show = named(await extract(), "show");
    expect(show?.gaps).toEqual([]);
    expect(linksIn([show as BehavioralSummary])).toEqual([
      ["report", undefined],
    ]);
  });
});
