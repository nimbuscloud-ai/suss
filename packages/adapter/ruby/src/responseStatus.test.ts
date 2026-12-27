import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { controllerActionsPattern } from "./__fixtures__/railsControllerPattern.js";
import { field, instanceMethodsByName, NodeMap } from "./ast.js";
import {
  collectFileConstants,
  emitConstantBindings,
} from "./facts/constants.js";
import { emitValueFacts } from "./facts/values.js";
import { emitRequireFacts } from "./facts.js";
import { parseRuby } from "./parser.js";
import { invocationSitesIn, methodBody } from "./paths/effects.js";
import { findRubyFiles } from "./project.js";
import { raisesIn } from "./raises.js";
import { helperResponse, responseBranches } from "./responseStatus.js";
import { bindEvaluator, methodDefinitionsIn } from "./values/evaluator.js";

import type {
  PlacedEffect,
  RawBranch,
  RawEffect,
  Reading,
} from "@suss/extractor";
import type { ExceptionClass } from "./exceptionClasses.js";
import type { ControllerActions } from "./pack.js";
import type { RbNode } from "./parser.js";
import type { RaiseRead } from "./raisedStatuses.js";
import type { EvaluatedFile } from "./values/evaluator.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** Rails' own response calls and the handful of Rack names these tests write. */
const RAILS_LIKE: Partial<ControllerActions> = {
  responseStatusCalls: [
    { name: "render", statusKeyword: "status" },
    { name: "head", statusArgument: 0, statusKeyword: "status" },
    { name: "redirect_to", statusKeyword: "status", defaultStatusCode: 302 },
  ],
  statusCodeNames: {
    ok: 200,
    created: 201,
    accepted: 202,
    no_content: 204,
    not_found: 404,
    unprocessable_entity: 422,
  },
};

async function actionMethod(actionBody: string) {
  const tree = await parseRuby(
    `class OrdersController < ApplicationController\n  def create\n${actionBody}\n  end\nend\n`,
  );
  const classNode = tree.rootNode.namedChildren[0];
  if (classNode === null || classNode === undefined) {
    throw new Error("the test source did not parse into a class");
  }
  const body = field(classNode, "body");
  if (body === null) {
    throw new Error("the test class parsed with no body");
  }
  const method = instanceMethodsByName(body).get("create");
  if (method === undefined) {
    throw new Error("the test class defines no create method");
  }
  return method;
}

/** An effect written above the body's first statement, under the guards it records. */
function atTheTop<E>(effect: E): PlacedEffect<E> {
  const preconditions =
    (effect as RawEffect).type === "invocation"
      ? (effect as Extract<RawEffect, { type: "invocation" }>).preconditions
      : undefined;
  return { effect, site: { line: 1, preconditions } };
}

async function branchesOf(
  actionBody: string,
  pattern: Partial<ControllerActions> = RAILS_LIKE,
  effects: Extract<RawEffect, { type: "invocation" }>[] = [],
  extraEffects?: RawBranch["extraEffects"],
): Promise<RawBranch[]> {
  const method = await actionMethod(actionBody);
  const branches = responseBranches(
    method,
    controllerActionsPattern(pattern),
    effects.map((effect) => ({ ...atTheTop(effect), call: method })),
    extraEffects?.map(atTheTop),
  );
  if (branches === null) {
    throw new Error("the walk read no branches for this action");
  }
  return branches;
}

/** The reading each branch claims, before a summary collapses it into a status. */
function readings(branches: readonly RawBranch[]): Array<Reading<number>> {
  return branches.map((branch) => {
    const reading = branch.statusCodeReading?.reading;
    if (reading === undefined) {
      throw new Error("a branch came back with no status reading");
    }
    return reading;
  });
}

/** Each branch's conditions written the way the summary shows them. */
function conditions(branches: readonly RawBranch[]): string[][] {
  return branches.map((branch) =>
    branch.conditions.map(
      (condition) =>
        `${condition.polarity === "negative" ? "!" : ""}${condition.sourceText}`,
    ),
  );
}

/** A single reading, for an action the walk gives exactly one branch. */
async function onlyReading(
  actionBody: string,
  pattern: Partial<ControllerActions> = RAILS_LIKE,
): Promise<Reading<number>> {
  const branches = await branchesOf(actionBody, pattern);
  expect(branches).toHaveLength(1);
  return readings(branches)[0] as Reading<number>;
}

describe("responseBranches, a status set before the action responds", () => {
  const SETTING: Partial<ControllerActions> = {
    ...RAILS_LIKE,
    statusWrites: [
      { receiver: "response", attribute: "status" },
      { receiver: "self", attribute: "status" },
    ],
  };

  it("sends it from a render with no status and from the implicit render, on the paths that set it", async () => {
    const branches = await branchesOf(
      [
        "    if item.nil?",
        "      response.status = :not_found",
        "      render json: {}",
        "      return",
        "    end",
        "    self.status = 202",
      ].join("\n"),
      SETTING,
    );
    expect(readings(branches)).toMatchObject([
      { kind: "written", value: 404 },
      { kind: "written", value: 202 },
    ]);
  });

  it("leaves a response with a status of its own alone, and reports a status it can't settle", async () => {
    expect(
      await onlyReading(
        "    response.status = 404\n    head :no_content",
        SETTING,
      ),
    ).toMatchObject({ kind: "written", value: 204 });
    expect(
      await onlyReading(
        "    response.status = params[:code]\n    render json: {}",
        SETTING,
      ),
    ).toMatchObject({ kind: "unreadable" });
  });

  it("leaves out a setter on a local, on another receiver, and one the pack doesn't list", async () => {
    expect(
      await onlyReading(
        [
          "    response = fetch_upstream",
          "    response.status = 500",
          "    other.status = 500",
          "    self.code = 500",
          "    render json: {}",
        ].join("\n"),
        SETTING,
      ),
    ).toEqual({ kind: "absent" });
  });
});

describe("responseBranches, reading one response call", () => {
  it("reads a status written as one of the names the pack declares", async () => {
    expect(
      await onlyReading("    render json: item, status: :created"),
    ).toMatchObject({ kind: "written", value: 201 });
  });

  it("reads a status written as a number", async () => {
    expect(
      await onlyReading("    render json: item, status: 422"),
    ).toMatchObject({ kind: "written", value: 422 });
  });

  it("reads the status a call takes as its first argument", async () => {
    expect(await onlyReading("    head :no_content")).toMatchObject({
      kind: "written",
      value: 204,
    });
  });

  it("prefers the keyword over the positional argument when a call writes both", async () => {
    expect(await onlyReading("    head :ok, status: :created")).toMatchObject({
      kind: "written",
      value: 201,
    });
  });

  it("follows a status through a local name", async () => {
    expect(
      await onlyReading(
        "    code = :created\n    render json: item, status: code",
      ),
    ).toMatchObject({ kind: "written", value: 201 });
  });

  it("leaves the reading absent when the call writes no status of its own", async () => {
    expect(await onlyReading("    render json: item")).toEqual({
      kind: "absent",
    });
  });

  it("gives a call its own declared default when it writes no status", async () => {
    expect(await onlyReading('    redirect_to "/orders"')).toMatchObject({
      kind: "written",
      value: 302,
    });
  });

  it("reads the status a redirect writes over that redirect's own default", async () => {
    expect(
      await onlyReading('    redirect_to "/orders", status: :not_found'),
    ).toMatchObject({ kind: "written", value: 404 });
  });

  it("reports a status it cannot settle on a number rather than claiming one", async () => {
    expect(
      await onlyReading("    render json: item, status: params[:code]"),
    ).toMatchObject({ kind: "unreadable" });
  });

  it("reports a name the pack does not declare rather than claiming a number", async () => {
    expect(await onlyReading("    head :teapot")).toMatchObject({
      kind: "unreadable",
    });
  });

  it("reads nothing when the pack declares no response calls", async () => {
    const method = await actionMethod("    head :no_content");
    expect(
      responseBranches(method, controllerActionsPattern({}), [], undefined),
    ).toBeNull();
  });

  it("reads a bare render written with no arguments at all", async () => {
    expect(await onlyReading("    render")).toEqual({ kind: "absent" });
  });

  it("reads nothing out of a method the action defines inside itself", async () => {
    expect(
      await onlyReading(
        "    def fallback\n      return render(json: {}, status: :created)\n    end\n    head :ok",
      ),
    ).toMatchObject({ kind: "written", value: 200 });
  });

  it("reads a status written as a constant another file defines", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-ruby-status-"));
    tempDirs.push(dir);
    const files: Record<string, string> = {
      "http.rb": "CREATED = 201\n",
      "orders_controller.rb": [
        'require "http"',
        "",
        "class OrdersController < ApplicationController",
        "  def create",
        "    render json: item, status: CREATED",
        "  end",
        "end",
        "",
      ].join("\n"),
    };
    for (const [name, source] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), source);
    }

    const db = new Database();
    const parsed: EvaluatedFile[] = [];
    const definitions = new Map<string, RbNode>();
    const constants = [];
    for (const file of findRubyFiles(dir)) {
      const tree = await parseRuby(fs.readFileSync(file, "utf8"));
      emitValueFacts(db, file, tree.rootNode);
      constants.push(collectFileConstants(file, tree.rootNode));
      for (const [key, method] of methodDefinitionsIn(file, tree.rootNode)) {
        definitions.set(key, method);
      }
      parsed.push({ file, root: tree.rootNode });
    }
    emitConstantBindings(db, constants);
    const known = new Set(parsed.map(({ file }) => file));
    for (const { file, root } of parsed) {
      emitRequireFacts(db, file, root, known);
    }
    bindEvaluator(db, { files: parsed, definitions });

    const controller = parsed.find((entry) =>
      entry.file.endsWith("orders_controller.rb"),
    ) as EvaluatedFile;
    const classNode = controller.root.namedChildren.find(
      (child) => child?.type === "class",
    ) as RbNode;
    const method = instanceMethodsByName(
      field(classNode, "body") as RbNode,
    ).get("create") as RbNode;

    const branches = responseBranches(
      method,
      controllerActionsPattern(RAILS_LIKE),
      [],
      undefined,
      { facts: db },
    ) as RawBranch[];
    expect(readings(branches)).toMatchObject([{ kind: "written", value: 201 }]);
  });

  it("reads no outcome at all from an action that only raises", async () => {
    const method = await actionMethod("    raise ArgumentError");
    expect(
      responseBranches(
        method,
        controllerActionsPattern(RAILS_LIKE),
        [],
        undefined,
      ),
    ).toBeNull();
  });
});

describe("responseBranches, one branch per path", () => {
  it("reports a status per arm when two branches each respond", async () => {
    const branches = await branchesOf(
      "    if item.save\n      render json: item, status: :created\n    else\n      render json: item.errors, status: :unprocessable_entity\n    end",
    );
    expect(readings(branches)).toMatchObject([
      { kind: "written", value: 201 },
      { kind: "written", value: 422 },
    ]);
    expect(conditions(branches)).toEqual([["item.save"], ["!item.save"]]);
    expect(branches.map((branch) => branch.isDefault)).toEqual([false, false]);
  });

  it("keeps one arm unreadable without touching the other", async () => {
    const branches = await branchesOf(
      "    if item.save\n      render json: item, status: params[:code]\n    else\n      render json: item.errors, status: :unprocessable_entity\n    end",
    );
    expect(readings(branches)).toMatchObject([
      { kind: "unreadable" },
      { kind: "written", value: 422 },
    ]);
  });

  it("ends the path at a response, so a render after one that already returned is not an outcome", async () => {
    const branches = await branchesOf(
      "    render json: item.errors, status: :unprocessable_entity and return\n    render json: item, status: :created",
    );
    expect(readings(branches)).toMatchObject([{ kind: "written", value: 422 }]);
  });

  it("reads a response the action returns, and the one left for everything else", async () => {
    const branches = await branchesOf(
      "    return render(json: {}, status: :not_found) if params[:id].blank?\n    render json: item, status: :ok",
    );
    expect(readings(branches)).toMatchObject([
      { kind: "written", value: 404 },
      { kind: "written", value: 200 },
    ]);
    expect(conditions(branches)).toEqual([
      ["params[:id].blank?"],
      ["!params[:id].blank?"],
    ]);
  });

  it("reads a response an if modifier gates", async () => {
    const branches = await branchesOf(
      "    render json: {}, status: :not_found if params[:id].blank?\n    render json: item, status: :ok",
    );
    expect(readings(branches)).toMatchObject([
      { kind: "written", value: 404 },
      { kind: "written", value: 200 },
    ]);
  });

  it("gives an action that responds once after doing work a single branch", async () => {
    const branches = await branchesOf(
      "    Order.destroy_all\n    head :no_content",
    );
    expect(readings(branches)).toMatchObject([{ kind: "written", value: 204 }]);
    expect(branches[0]?.conditions).toEqual([]);
    expect(branches[0]?.isDefault).toBe(true);
  });

  it("reads one response after a case whose arms only pick a value", async () => {
    const branches = await branchesOf(
      '    @shade = case params[:hour]\n    when "dusk" then "late"\n    when "dawn" then "early"\n    else "noon"\n    end\n    render json: @shade, status: :ok',
    );
    expect(readings(branches)).toMatchObject([{ kind: "written", value: 200 }]);
    expect(conditions(branches)).toEqual([[]]);
  });

  it("keeps an arm of a case that responds apart from the arms that run on", async () => {
    const branches = await branchesOf(
      '    case params[:hour]\n    when "midnight" then return head(:not_found)\n    when "dawn" then @shade = "early"\n    end\n    render json: @shade, status: :ok',
    );
    expect(readings(branches)).toMatchObject([
      { kind: "written", value: 404 },
      { kind: "written", value: 200 },
    ]);
    expect(conditions(branches)).toEqual([
      ['params[:hour] == "midnight"'],
      ['!params[:hour] == "midnight"'],
    ]);
  });

  it("gives a path that ends in a bare return the implicit render", async () => {
    const branches = await branchesOf(
      "    return if params[:id].blank?\n    render json: item, status: :ok",
    );
    expect(readings(branches)).toMatchObject([
      { kind: "written", value: 200 },
      { kind: "absent" },
    ]);
    expect(conditions(branches)).toEqual([
      ["!params[:id].blank?"],
      ["params[:id].blank?"],
    ]);
  });

  it("gives a body that responds nowhere one branch with no reading", async () => {
    const branches = await branchesOf("    Order.create!(order_params)");
    expect(readings(branches)).toEqual([{ kind: "absent" }]);
    expect(branches[0]?.isDefault).toBe(true);
  });

  it("reads a format block per response, and the path where no format ran", async () => {
    const branches = await branchesOf(
      "    respond_to do |format|\n      format.json { render json: item, status: :ok }\n      format.html { render html: '', status: :accepted }\n    end",
    );
    expect(readings(branches)).toMatchObject([
      { kind: "written", value: 200 },
      { kind: "written", value: 202 },
      { kind: "absent" },
    ]);
    expect(conditions(branches)[0]).toEqual([
      "some iteration of: respond_to",
      "some iteration of: format.json",
    ]);
  });

  const FORMATS: Partial<ControllerActions> = {
    ...RAILS_LIKE,
    formatSwitch: { name: "respond_to", matchesEvery: ["any", "all"] },
  };

  it("reads each format block as one branch when the pack declares the format switch", async () => {
    const branches = await branchesOf(
      "    respond_to do |format|\n      format.html { redirect_to root_path }\n      format.json { render json: item, status: :created }\n    end",
      FORMATS,
    );
    expect(readings(branches)).toMatchObject([
      { kind: "written", value: 302 },
      { kind: "written", value: 201 },
    ]);
    expect(conditions(branches)).toEqual([
      ["format.html"],
      ["!format.html", "format.json"],
    ]);
  });

  it("keeps the calls in one format arm off another arm's response", async () => {
    const method = await actionMethod(
      [
        "    respond_to do |format|",
        "      format.html { prepare_page }",
        "      format.json { render json: item, status: :ok }",
        "    end",
      ].join("\n"),
    );
    const pattern = controllerActionsPattern(FORMATS);
    const read = methodBody(method, { formatSwitch: pattern.formatSwitch });
    const effects =
      read === null
        ? []
        : invocationSitesIn(read, new Set(["respond_to", "render"]));
    const branches = responseBranches(method, pattern, effects, undefined);
    expect(
      (branches ?? []).map((branch) => ({
        conditions: branch.conditions.map(
          (c) => `${c.polarity === "negative" ? "!" : ""}${c.sourceText}`,
        ),
        callees: branch.effects.map((effect) =>
          effect.type === "invocation" ? effect.callee : effect.type,
        ),
      })),
    ).toEqual([
      { conditions: ["!format.html", "format.json"], callees: ["item"] },
      { conditions: ["format.html"], callees: ["prepare_page"] },
    ]);
  });

  it("keeps a helper's responses in one format arm off a later arm", async () => {
    const tree = await parseRuby(
      [
        "class ReportsController < ApplicationController",
        "  def index",
        "    respond_to do |format|",
        "      format.csv { send_export }",
        "      format.turbo_stream { head :accepted }",
        "    end",
        "  end",
        "",
        "  private",
        "",
        "  def send_export",
        "    head :ok if ready?",
        "  end",
        "end",
      ].join("\n"),
    );
    const classBody = field(tree.rootNode.namedChildren[0] as RbNode, "body");
    const methods = instanceMethodsByName(classBody as RbNode);
    const pattern = controllerActionsPattern(FORMATS);
    const helper = helperResponse(
      methods.get("send_export") as RbNode,
      pattern,
      undefined,
    );
    const branches = responseBranches(
      methods.get("index") as RbNode,
      pattern,
      [],
      undefined,
      {
        respondingHelper: (name) => (name === "send_export" ? helper : null),
      },
    );
    expect(
      (branches ?? []).map((branch) => [
        branch.statusCodeReading?.reading.kind === "written"
          ? branch.statusCodeReading.reading.value
          : "implicit",
        ...branch.conditions.map(
          (c) => `${c.polarity === "negative" ? "!" : ""}${c.sourceText}`,
        ),
      ]),
    ).toEqual([
      [200, "format.csv", "ready?"],
      [202, "!format.csv", "format.turbo_stream"],
      ["implicit", "format.csv", "!ready?"],
    ]);
  });

  it("runs the format that accepts every request when no other format matched", async () => {
    const branches = await branchesOf(
      "    respond_to do |format|\n      format.any { head :not_found }\n      format.json { render json: {}, status: :not_found }\n    end",
      FORMATS,
    );
    expect(readings(branches)).toMatchObject([
      { kind: "written", value: 404 },
      { kind: "written", value: 404 },
    ]);
    expect(conditions(branches)).toEqual([["!format.json"], ["format.json"]]);
  });

  it("keeps each format.any that lists formats, ahead of a format.all catch-all", async () => {
    const branches = await branchesOf(
      [
        "    respond_to do |format|",
        "      format.any(:html, :atom) { redirect_to login_path }",
        "      format.any(:xml, :json) { head :unauthorized }",
        "      format.all { head :not_acceptable }",
        "    end",
      ].join("\n"),
      {
        ...FORMATS,
        statusCodeNames: {
          ...FORMATS.statusCodeNames,
          unauthorized: 401,
          not_acceptable: 406,
        },
      },
    );
    expect(readings(branches)).toMatchObject([
      { kind: "written", value: 302 },
      { kind: "written", value: 401 },
      { kind: "written", value: 406 },
    ]);
    expect(conditions(branches)).toEqual([
      ["format.any(:html, :atom)"],
      ["!format.any(:html, :atom)", "format.any(:xml, :json)"],
      ["!format.any(:html, :atom)", "!format.any(:xml, :json)"],
    ]);
  });

  it("keeps reading the block as a loop when it does more than pick a format", async () => {
    const branches = await branchesOf(
      "    respond_to do |format|\n      log_request\n      format.json { render json: item, status: :ok }\n    end",
      FORMATS,
    );
    expect(conditions(branches)[0]).toEqual([
      "some iteration of: respond_to",
      "some iteration of: format.json",
    ]);
  });
});

describe("responseBranches, the clauses of a begin and of a method", () => {
  /** Each branch as the status it sends, or "implicit", with the conditions on it. */
  async function responses(...lines: string[]): Promise<string[]> {
    const branches = await branchesOf(
      lines.map((line) => `    ${line}`).join("\n"),
    );
    const written = conditions(branches);
    return readings(branches).map((reading, at) =>
      [
        reading.kind === "written" ? reading.value : "implicit",
        ...(written[at] ?? []),
      ].join(" "),
    );
  }

  const CREATED = "head :created";
  const MISSING = "head :not_found";
  const INVALID = "head :unprocessable_entity";

  it.each([
    [
      "a rescue of the method's own",
      ["read", CREATED, "rescue Missing", MISSING],
      ["201", "404 catch"],
    ],
    [
      "a rescue per class",
      ["read", CREATED, "rescue Missing", MISSING, "rescue Invalid", INVALID],
      ["201", "404 catch", "422 catch"],
    ],
    [
      "an else that responds",
      ["read", "rescue Missing", MISSING, "else", CREATED],
      ["404 catch", "201"],
    ],
    [
      "an ensure that cleans up",
      ["read", CREATED, "rescue Missing", MISSING, "ensure", "close"],
      ["201", "404 catch"],
    ],
    [
      "an ensure that responds after a body and rescues that do not",
      [
        "read",
        "rescue Missing",
        "flash[:alert] = 'gone' if loud?",
        "ensure",
        CREATED,
      ],
      ["201", "201 catch"],
    ],
    [
      "a rescue in a block",
      ["items.each do |item|", MISSING, "rescue Missing", INVALID, "end"],
      [
        "404 some iteration of: items.each",
        "422 some iteration of: items.each catch",
        "implicit",
      ],
    ],
    [
      "a rescue modifier",
      ["found = read rescue (return head(:not_found))", CREATED],
      ["404 catch", "201"],
    ],
    [
      "a rescue that raises again",
      ["read", CREATED, "rescue Missing", "raise", "rescue Invalid", INVALID],
      ["201", "422 catch"],
    ],
    [
      "nested begins",
      [
        "begin",
        "  read",
        "rescue Missing",
        `  ${MISSING}`,
        "end",
        CREATED,
        "rescue Invalid",
        INVALID,
      ],
      ["404 catch", "201", "422 catch"],
    ],
  ])("reads %s", async (_form, lines, expected) => {
    expect(await responses(...lines)).toEqual(expected);
  });

  it.each([
    [
      "a response on the right of an and",
      ["missing? and head(:not_found)"],
      ["404 missing?", "implicit !missing?"],
    ],
    [
      "a return on the right of an or",
      ["found = read or return head(:not_found)", CREATED],
      ["404 !found = read", "201 found = read"],
    ],
    [
      "a response on each arm of a ternary",
      ["missing? ? head(:not_found) : head(:created)"],
      ["404 missing?", "201 !missing?"],
    ],
    [
      "a begin whose value is assigned",
      [
        "found = begin",
        "  read",
        "rescue Missing",
        "  return head(:not_found)",
        "end",
        CREATED,
      ],
      ["404 catch", "201"],
    ],
    [
      "a return inside the value of a return",
      ["return begin", "  return if done?", `  ${CREATED}`, "end"],
      ["201 !done?", "implicit done?"],
    ],
    [
      "a response on one side of a return's value",
      ["return cached? || head(:not_found)"],
      ["404 !cached?", "implicit cached?"],
    ],
    [
      "a return whose value is a raise",
      ["return raise Missing if missing?", CREATED],
      ["201 !missing?"],
    ],
  ])("reads %s", async (_form, lines, expected) => {
    expect(await responses(...lines)).toEqual(expected);
  });
});

describe("responseBranches, a call that checks the request", () => {
  const CHECKED: Partial<ControllerActions> = {
    ...RAILS_LIKE,
    responseStatusCalls: [
      ...(RAILS_LIKE.responseStatusCalls ?? []),
      { name: "check_token", defaultStatusCode: 401, checksTheRequest: true },
    ],
  };

  it.each([
    [
      "check_token { |token| known?(token) }\n    head :created",
      ["401 when !check_token", "201 when check_token"],
    ],
    [
      "check_token if params[:secret]\n    head :created",
      [
        "401 when params[:secret], !check_token",
        "201 when params[:secret], check_token",
        "201 when !params[:secret]",
      ],
    ],
    ["other.check_token\n    head :created", ["201 when "]],
  ])("responds only where the check fails: %s", async (body, outcomes) => {
    const branches = await branchesOf(`    ${body}`, CHECKED);
    const written = conditions(branches);
    expect(
      readings(branches).map((reading, index) => {
        const status = reading.kind === "written" ? reading.value : "implicit";
        return `${status} when ${written[index]?.join(", ")}`;
      }),
    ).toEqual(outcomes);
  });
});

describe("responseBranches, an endless method", () => {
  it.each([
    ["def create = head(:not_found)", ["404"]],
    [
      "def create = missing? ? head(:not_found) : head(:created)",
      ["404", "201"],
    ],
  ])("reads what %s responds with", async (source, statuses) => {
    const tree = await parseRuby(source);
    const branches = responseBranches(
      tree.rootNode.namedChildren[0] as RbNode,
      controllerActionsPattern(RAILS_LIKE),
      [],
      undefined,
    );
    expect(
      readings(branches ?? []).map((reading) =>
        reading.kind === "written" ? String(reading.value) : reading.kind,
      ),
    ).toEqual(statuses);
  });

  it.each([
    ["def create = check!", ["204 when ready?", "implicit when !ready?"]],
    ["def create = (check!)", ["204 when ready?", "implicit when !ready?"]],
    [
      "def create = admin? ? head(:ok) : check!",
      [
        "204 when !admin?, ready?",
        "200 when admin?",
        "implicit when !admin?, !ready?",
      ],
    ],
  ])(
    "splits %s where the helper responds on some paths",
    async (source, outcomes) => {
      const tree = await parseRuby(
        `class A\n  ${source}\n  def check! = (head(:no_content) if ready?)\nend`,
      );
      const body = field(tree.rootNode.namedChildren[0] as RbNode, "body");
      const methods = instanceMethodsByName(body as RbNode);
      const pattern = controllerActionsPattern(RAILS_LIKE);
      const helper = helperResponse(
        methods.get("check!") as RbNode,
        pattern,
        undefined,
      );
      const branches = responseBranches(
        methods.get("create") as RbNode,
        pattern,
        [],
        undefined,
        { respondingHelper: (name) => (name === "check!" ? helper : null) },
      );
      const written = conditions(branches ?? []);
      expect(
        readings(branches ?? []).map((reading, index) => {
          const status =
            reading.kind === "written" ? reading.value : "implicit";
          return `${status} when ${written[index]?.join(", ")}`;
        }),
      ).toEqual(outcomes);
    },
  );

  it("raises what its expression raises", async () => {
    const tree = await parseRuby("def create = raise(Denied)");
    const method = tree.rootNode.namedChildren[0] as RbNode;
    expect(raisesIn(method).map((call) => call.text)).toEqual([
      "raise(Denied)",
    ]);
  });
});

describe("responseBranches, effects per branch", () => {
  const gated = (sourceText: string, polarity: "positive" | "negative") => ({
    type: "invocation" as const,
    callee: `work_${polarity}`,
    args: [],
    async: false,
    preconditions: [
      { sourceText, structured: null, polarity, source: "explicit" as const },
    ],
  });

  it("leaves a call off a branch whose conditions rule it out", async () => {
    const branches = await branchesOf(
      "    if item.save\n      render json: item, status: :created\n    else\n      render json: item.errors, status: :unprocessable_entity\n    end",
      RAILS_LIKE,
      [gated("item.save", "positive"), gated("item.save", "negative")],
    );
    expect(
      branches.map((branch) =>
        branch.effects.map((effect) =>
          effect.type === "invocation" ? effect.callee : effect.type,
        ),
      ),
    ).toEqual([["work_positive"], ["work_negative"]]);
  });

  it("keeps a write in one arm on that arm's condition when the arms of a case fold", async () => {
    const branches = await branchesOf(
      '    case params[:hour]\n    when "dusk" then audit_dusk\n    end\n    head :ok',
      RAILS_LIKE,
      [gated('params[:hour] == "dusk"', "positive")],
    );
    expect(conditions(branches)).toEqual([[]]);
    expect(
      branches.map((branch) =>
        branch.effects.map((effect) =>
          effect.type === "invocation" ? effect.callee : effect.type,
        ),
      ),
    ).toEqual([["work_positive"]]);
  });

  it("puts the effects a recognizer built on every branch", async () => {
    const branches = await branchesOf(
      "    if item.save\n      head :created\n    else\n      head :no_content\n    end",
      RAILS_LIKE,
      [],
      [{ type: "stateChange", variable: "counter" }],
    );
    expect(branches).toHaveLength(2);
    for (const branch of branches) {
      expect(branch.extraEffects).toEqual([
        { type: "stateChange", variable: "counter" },
      ]);
    }
  });
});

describe("responseBranches, reading a raise", () => {
  it("ends a path at a raise with a throw of the class the caller read for it", async () => {
    const method = await actionMethod(
      "    raise Denied if locked?\n    head :created",
    );
    const raised = new NodeMap<RaiseRead[]>();
    for (const call of raisesIn(method)) {
      const exception: ExceptionClass = {
        name: "Denied",
        ancestors: ["StandardError", "Exception"],
        incomplete: false,
        subclassesFrom: null,
        unreadFrom: [],
      };
      raised.set(call, [{ call, exception, under: {} }]);
    }
    const branches = responseBranches(
      method,
      controllerActionsPattern(RAILS_LIKE),
      [],
      undefined,
      { raises: { raised, handlers: [] } },
    );
    expect(
      branches?.map((branch) => [
        branch.terminal.kind,
        branch.terminal.exceptionType,
        branch.conditions.map((condition) => condition.polarity),
      ]),
    ).toEqual([
      ["response", null, ["negative"]],
      ["throw", "Denied", ["positive"]],
    ]);
  });

  it("leaves a path that raises out when the caller does not ask for raises", async () => {
    const branches = await branchesOf(
      "    raise Denied if locked?\n    head :created",
    );
    expect(branches.map((branch) => branch.terminal.kind)).toEqual([
      "response",
    ]);
  });
});
