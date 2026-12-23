import { describe, expect, it } from "vitest";

import { servingMethods } from "@suss/behavioral-ir";

import { extractRailsProject } from "./__fixtures__/railsProject.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

/** An action routed at GET, POST and DELETE, with this body. */
const sourcesWith = (body: string): Record<string, string> => ({
  "config/routes.rb": `
Rails.application.routes.draw do
  match "/login", to: "sessions#login", via: [:get, :post, :delete]
end
`,
  "app/controllers/sessions_controller.rb": `
class SessionsController < ActionController::Base
  def login
${body}
  end
end
`,
});

function statusesOf(summary: BehavioralSummary): unknown[] {
  return summary.transitions.flatMap(({ output }) =>
    output.type === "response" && output.statusCode?.type === "literal"
      ? [output.statusCode.value]
      : [],
  );
}

/** The statuses each route sends for its own method, by method. */
async function statusesByMethod(
  body: string,
): Promise<Record<string, unknown[]>> {
  const summaries = await extractRailsProject(sourcesWith(body));
  return Object.fromEntries(
    summaries.flatMap((summary) => {
      const semantics = summary.identity.boundaryBinding?.semantics;
      return semantics?.name === "rest" && semantics.method !== null
        ? [
            [
              semantics.method,
              statusesOf(servingMethods(summary, [semantics.method])),
            ],
          ]
        : [];
    }),
  );
}

describe("an action that tests the request's method", () => {
  it.each([
    [
      "the question for each method",
      `
    if request.post?
      head 201
    elsif request.get? || request.head?
      head 200
    else
      head 405
    end`,
    ],
    [
      "a question asked the other way round",
      `
    unless request.post?
      return head(405) if !request.get?
      return head(200)
    end
    head 201`,
    ],
    [
      "the method's text",
      `
    if request.request_method == "POST"
      head 201
    elsif request.method == "GET"
      head 200
    else
      head 405
    end`,
    ],
    [
      "a list of methods",
      `
    if %w[GET HEAD].include?(request.method)
      head 200
    elsif ["POST", "PUT"].include?(request.request_method)
      head 201
    else
      head 405
    end`,
    ],
    [
      "a case on the method",
      `
    case request.method
    when "POST" then head 201
    when "GET", "HEAD" then head 200
    else head 405
    end`,
    ],
  ])("sends one status per route through %s", async (_, body) => {
    expect(await statusesByMethod(body)).toEqual({
      GET: [200],
      POST: [201],
      DELETE: [405],
    });
  });

  it("keeps every status when the question isn't about the method", async () => {
    const both = [201, 200];
    expect(
      await statusesByMethod(`
    if request.xhr?
      head 201
    else
      head 200
    end`),
    ).toEqual({ GET: both, POST: both, DELETE: both });
  });

  it("keeps every status when request is a local of the action's own", async () => {
    const both = [201, 200];
    expect(
      await statusesByMethod(`
    request = build_upstream_request
    if request.post?
      head 201
    else
      head 200
    end`),
    ).toEqual({ GET: both, POST: both, DELETE: both });
  });
});
