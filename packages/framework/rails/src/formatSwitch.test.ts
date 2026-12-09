import { describe, expect, it } from "vitest";

import { extractRailsProject } from "./__fixtures__/railsProject.js";

import type { BehavioralSummary, Predicate } from "@suss/behavioral-ir";

const SOURCES: Record<string, string> = {
  "config/routes.rb": `
Rails.application.routes.draw do
  resources :boards, only: [:show]
end
`,
  "app/controllers/application_controller.rb": `
class ApplicationController < ActionController::Base
  before_action :require_login

  private

  def require_login
    return if signed_in?

    respond_to do |format|
      format.any(:html, :atom) { redirect_to sign_in_path }
      format.any(:xml, :js, :json, :turbo_stream) { head :unauthorized }
      format.all { head :not_acceptable }
    end
  end
end
`,
  "app/controllers/boards_controller.rb": `
class BoardsController < ApplicationController
  def show
    render json: {}
  end
end
`,
};

function conditionText(condition: Predicate): string {
  if (condition.type === "negation") {
    return `!${conditionText(condition.operand)}`;
  }

  return "sourceText" in condition && typeof condition.sourceText === "string"
    ? condition.sourceText
    : condition.type;
}

/** Each outcome of `BoardsController#show` as its status, beside the conditions on it. */
function outcomesOfShow(summaries: readonly BehavioralSummary[]): string[][] {
  const show = summaries.find(
    (summary) =>
      summary.kind === "handler" &&
      summary.identity.exportPath?.join(".") === "BoardsController.show",
  );
  expect(show).toBeDefined();
  return (show?.transitions ?? []).map((transition) => [
    transition.output.type === "response" &&
    transition.output.statusCode?.type === "literal"
      ? String(transition.output.statusCode.value)
      : transition.output.type,
    ...transition.conditions.map(conditionText),
  ]);
}

describe("respond_to arms in a Rails login filter", () => {
  it("keeps each format.any that lists formats, and runs format.all after them", async () => {
    expect(outcomesOfShow(await extractRailsProject(SOURCES))).toEqual([
      ["302", "!signed_in?", "format.any(:html, :atom)"],
      [
        "401",
        "!signed_in?",
        "!format.any(:html, :atom)",
        "format.any(:xml, :js, :json, :turbo_stream)",
      ],
      [
        "406",
        "!signed_in?",
        "!format.any(:html, :atom)",
        "!format.any(:xml, :js, :json, :turbo_stream)",
      ],
      ["200"],
    ]);
  });
});
