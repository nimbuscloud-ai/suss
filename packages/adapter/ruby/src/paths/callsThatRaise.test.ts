/** Which calls of project methods end the path of an action, over a small Rails app. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { railsTestPack } from "../__fixtures__/railsControllerPattern.js";
import { METHOD_TYPES } from "../ast.js";
import { parseRuby } from "../parser.js";
import { extractRubyProject } from "../project.js";
import { methodsThatMayRaise } from "./lastStatement.js";

import type { BehavioralSummary, Predicate } from "@suss/behavioral-ir";

const pack = railsTestPack({
  responseStatusCalls: [{ name: "render", statusKeyword: "status" }],
});

const HELPERS = `
class ApplicationController < ActionController::API
  def fail_now
    raise ArgumentError
  end

  def fail_deep
    note
    (fail_now)
  end

  def fail_otherwise(which)
    if which == 1
      raise ArgumentError
    elsif which == 2
      fail_now
    else
      fail_deep
    end
  end

  def fail_unless(which)
    unless which
      fail_now
    else
      return fail_deep
    end
  end

  def fail_by_case(which)
    case which
    when 1 then fail_now
    else raise ArgumentError
    end
  end

  def fail_by_pattern(which)
    case which
    in 1 then fail_now
    in Integer then raise ArgumentError
    end
  end

  def fail_rescued
    fail_now
  rescue ArgumentError
    raise KeyError
  end

  def fail_at_last
    note
  ensure
    raise ArgumentError
  end

  def fail_for_some(which)
    raise ArgumentError if which
  end

  def fail_by_some_cases(which)
    case which
    when 1 then fail_now
    end
  end

  def left
    raise NotImplementedError, "later"
  end

  def note
  end
end

class Guard
  def refuse
    raise ArgumentError
  end
end

class Opened
  def refuse
    raise ArgumentError
  end
end

class Opened
  def refuse
    1
  end
end
`;

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-rb-raising-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function writes(file: string, text: string): string {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
  return full;
}

/** The statements that never come back, each one under an \`if\` in an action of its own. */
async function endingAmong(statements: readonly string[]): Promise<string[]> {
  const actions = statements.map((statement, at) => {
    const lines = statement.split("\n").map((line) => `      ${line}`);
    return `
  def at_${at}
    if params[:refused]
${lines.join("\n")}
    end
    render json: {}, status: 200
  end`;
  });
  const { summaries } = await extractRubyProject({
    files: [
      writes("app/controllers/application_controller.rb", HELPERS),
      writes(
        "app/controllers/things_controller.rb",
        `class ThingsController < ApplicationController\n${actions.join("\n")}\nend\n`,
      ),
    ],
    packs: [pack],
    workspaceRoot: root,
    cacheDir: null,
  });
  return statements.filter((_, at) => skipsTheIf(summaries, `at_${at}`));
}

/** Whether an action sends its response only where `refused` is false. */
function skipsTheIf(
  summaries: readonly BehavioralSummary[],
  action: string,
): boolean {
  const sent = summaries
    .find(({ identity }) => identity.name === action)
    ?.transitions.filter(({ output }) => output.type === "response");
  expect(sent?.length).toBeGreaterThan(0);
  return sent?.every(({ conditions }) => conditions.some(isOther)) === true;
}

function isOther(condition: Predicate): boolean {
  const isNegative =
    condition.type === "negation" ||
    (condition.type === "truthinessCheck" && condition.negated);
  return isNegative && JSON.stringify(condition).includes("refused");
}

describe("a call of a method that always raises", () => {
  it("ends the path", async () => {
    const statements = [
      "fail_now",
      "fail_deep",
      "fail_otherwise(params[:kind])",
      "fail_unless(params[:kind])",
      "fail_by_case(params[:kind])",
      "fail_by_pattern(params[:kind])",
      "fail_rescued",
      "fail_at_last",
      "Guard.new.refuse",
    ];

    expect(await endingAmong(statements)).toEqual(statements);
  });

  it("doesn't end it when the call may come back", async () => {
    const statements = [
      "fail_for_some(params[:kind])",
      "fail_by_some_cases(params[:kind])",
      "left",
      "Opened.new.refuse",
      "Guard.new&.refuse",
      "Guard.new.refuse { 1 }",
      "Guard.new.refuse(&:note)",
      "[1].each { fail_now }",
      "fail_now = params[:kind]\nfail_now",
    ];

    expect(await endingAmong(statements)).toEqual([]);
  });
});

describe("a method whose last statement may raise", () => {
  it("says which methods would have to raise too", async () => {
    const { rootNode } = await parseRuby(HELPERS);
    const methods = [...METHOD_TYPES].flatMap((type) =>
      rootNode.descendantsOfType(type).filter((one) => one !== null),
    );
    const needs = Object.fromEntries(
      methodsThatMayRaise(methods).map(({ name, ifThrows }) => [
        name,
        ifThrows,
      ]),
    );

    expect(needs).toEqual({
      fail_now: [],
      fail_deep: ["fail_now"],
      fail_otherwise: ["fail_now", "fail_deep"],
      fail_unless: ["fail_now", "fail_deep"],
      fail_by_case: ["fail_now"],
      fail_by_pattern: ["fail_now"],
      fail_rescued: ["fail_now"],
      fail_at_last: [],
      refuse: [],
    });
  });
});
