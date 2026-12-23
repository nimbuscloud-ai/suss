/**
 * The checks of `ActionController::HttpAuthentication`. Each case is one
 * controller with the actions `a` and `b`, which render on their own. The
 * statuses are the ones Rails 8.1.3.1 sends for the same source, asked
 * with no credentials and with good ones.
 */

import { beforeAll, describe, expect, it } from "vitest";

import { readWrapperMetadata } from "@suss/behavioral-ir";

import { extractRailsProject } from "./__fixtures__/railsProject.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

/** A controller's class body, and the statuses of its actions `a` and `b`. */
type Case = readonly [
  name: string,
  body: string,
  statuses: readonly [a: readonly number[], b: readonly number[]],
];

const NAME_AND_PASSWORD = 'name: "admin", password: "let-me-in"';

const CASES: readonly Case[] = [
  [
    "http_basic_authenticate_with on every action",
    `http_basic_authenticate_with ${NAME_AND_PASSWORD}`,
    [
      [200, 401],
      [200, 401],
    ],
  ],
  [
    "http_basic_authenticate_with, except:",
    `http_basic_authenticate_with ${NAME_AND_PASSWORD}, realm: "Admin", except: :a`,
    [[200], [200, 401]],
  ],
  [
    "http_basic_authenticate_with, only:, declared twice",
    `http_basic_authenticate_with ${NAME_AND_PASSWORD}, only: %i[a]
  http_basic_authenticate_with ${NAME_AND_PASSWORD}, only: %i[a]`,
    [[200, 401], [200]],
  ],
  [
    "http_basic_authenticate_with called by a class method",
    `def self.locked(**options)
    http_basic_authenticate_with(${NAME_AND_PASSWORD}, **options)
  end
  locked only: :a`,
    [[200, 401], [200]],
  ],
  [
    "authenticate_or_request_with_http_basic in a filter's block",
    `before_action(only: :a) do
    authenticate_or_request_with_http_basic("Admin") { |name, password| known?(name, password) }
  end`,
    [[200, 401], [200]],
  ],
  [
    "http_basic_authenticate_or_request_with in an endless method",
    `before_action :check
  private def check = http_basic_authenticate_or_request_with(${NAME_AND_PASSWORD})`,
    [
      [200, 401],
      [200, 401],
    ],
  ],
  [
    "authenticate_with_http_basic, then request_http_basic_authentication",
    `before_action :check, only: :b
  private def check
    if (user = authenticate_with_http_basic { |name, password| find(name, password) })
      @user = user
    else
      request_http_basic_authentication
    end
  end`,
    [[200], [200, 401]],
  ],
  [
    "authenticate_or_request_with_http_token after a return",
    `before_action :check
  private def check
    return if params[:open]
    authenticate_or_request_with_http_token { |token, options| known?(token) }
  end`,
    [
      [200, 401],
      [200, 401],
    ],
  ],
  [
    "authenticate_with_http_token beside a response of the app's own",
    `before_action :check, only: :a
  private def check
    authenticate_with_http_token { |token| known?(token) } || head(:forbidden)
  end`,
    [[200, 403], [200]],
  ],
  [
    "request_http_token_authentication in an action",
    `def a
    return request_http_token_authentication("Admin") unless params[:open]
    render plain: "a"
  end`,
    [[200, 401], [200]],
  ],
  [
    "authenticate_or_request_with_http_digest",
    `before_action :check, except: :b
  private def check
    authenticate_or_request_with_http_digest("Admin") { |name| password_of(name) }
  end`,
    [[200, 401], [200]],
  ],
];

const ACTIONS = ["a", "b"] as const;

function projectOf(bodies: readonly string[]): Record<string, string> {
  const sources: Record<string, string> = {
    "app/controllers/application_controller.rb": `
class ApplicationController < ActionController::Base
  def a = render(plain: "a")
  def b = render(plain: "b")
end
`,
  };
  const routes: string[] = [];
  bodies.forEach((body, index) => {
    sources[`app/controllers/case${index}_controller.rb`] =
      `class Case${index}Controller < ApplicationController\n  ${body}\nend\n`;
    for (const action of ACTIONS) {
      routes.push(
        `  get "/case${index}/${action}", to: "case${index}#${action}"`,
      );
    }
  });
  sources["config/routes.rb"] =
    `Rails.application.routes.draw do\n${routes.join("\n")}\nend\n`;
  return sources;
}

function routeAt(
  summaries: readonly BehavioralSummary[],
  path: string,
): BehavioralSummary {
  const route = summaries.find((summary) => {
    const semantics = summary.identity.boundaryBinding?.semantics;
    return semantics?.name === "rest" && semantics.path === path;
  });
  if (route === undefined) {
    throw new Error(`no summary for ${path}`);
  }
  return route;
}

function statusesOf(route: BehavioralSummary): number[] {
  const statuses = route.transitions.flatMap(({ output }) =>
    output.type === "response" && output.statusCode?.type === "literal"
      ? [Number(output.statusCode.value)]
      : [],
  );
  return [...new Set(statuses)].sort();
}

describe("the checks of ActionController::HttpAuthentication", () => {
  let summaries: BehavioralSummary[] = [];

  beforeAll(async () => {
    summaries = await extractRailsProject(
      projectOf(CASES.map(([, body]) => body)),
    );
  });

  CASES.forEach(([name, , statuses], index) => {
    it(`reads ${name}`, () => {
      expect(
        ACTIONS.map((action) =>
          statusesOf(routeAt(summaries, `/case${index}/${action}`)),
        ),
      ).toEqual(statuses);
    });
  });

  it("sends 401 where the check fails, and hands the request on where it passes", () => {
    const check = summaries.find(({ identity }) =>
      identity.name.endsWith("http_basic_authenticate_with#0"),
    );
    const passed = {
      type: "opaque",
      sourceText: "http_basic_authenticate_with",
    };
    expect(check?.kind).toBe("middleware");
    expect(check?.confidence.level).toBe("high");
    expect(check?.transitions).toMatchObject([
      {
        conditions: [{ type: "negation", operand: passed }],
        output: {
          type: "response",
          statusCode: { type: "literal", value: 401 },
        },
      },
      { conditions: [passed], output: { type: "delegate" } },
    ]);
  });

  it("keeps the name and the password out of the summaries", () => {
    expect(JSON.stringify(summaries)).not.toContain("let-me-in");
  });

  it("puts a check in doubt when it's declared under a condition", async () => {
    const read = await extractRailsProject(
      projectOf([
        `http_basic_authenticate_with ${NAME_AND_PASSWORD} if ENV["LOCKED"]`,
      ]),
    );
    const route = routeAt(read, "/case0/a");
    expect(readWrapperMetadata(route)?.applied).toMatchObject([
      { mayNotRun: 'this filter is declared under `if ENV["LOCKED"]`' },
    ]);
    const denied = route.transitions.find(({ output }) => {
      return (
        output.type === "response" &&
        output.statusCode?.type === "literal" &&
        output.statusCode.value === 401
      );
    });
    expect(denied?.confidence?.level).toBe("low");
  });
});
