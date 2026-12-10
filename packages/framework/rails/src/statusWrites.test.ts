import { describe, expect, it } from "vitest";

import { extractRailsProject } from "./__fixtures__/railsProject.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const SOURCES: Record<string, string> = {
  "config/routes.rb": `
Rails.application.routes.draw do
  resources :keys, only: [:index, :show, :create, :update, :destroy]
end
`,
  "app/controllers/application_controller.rb": `
class ApplicationController < ActionController::Base
end
`,
  "app/controllers/keys_controller.rb": `
class KeysController < ApplicationController
  def index
    response.status = 404
    render json: { missing: true }
  end

  def show
    if params[:id] == "x"
      response.status = :gone
      render json: { gone: true }
      return
    end
    render json: { ok: true }
  end

  def create
    self.status = 202
  end

  def update
    response.status = 404
    render json: { ok: true }, status: :ok
  end

  def destroy
    response = fetch_upstream
    response.status = 500
    render json: { ok: true }
  end
end
`,
};

/** Each action's statuses, by action name. */
function statusesByAction(
  summaries: readonly BehavioralSummary[],
): Record<string, unknown[]> {
  return Object.fromEntries(
    summaries.flatMap((summary) => {
      const path = summary.identity.exportPath?.join(".") ?? "";
      if (summary.kind !== "handler" || !path.startsWith("KeysController.")) {
        return [];
      }
      return [
        [
          path.slice("KeysController.".length),
          summary.transitions.map((transition) =>
            transition.output.type === "response" &&
            transition.output.statusCode?.type === "literal"
              ? transition.output.statusCode.value
              : transition.output.type,
          ),
        ],
      ];
    }),
  );
}

describe("a status a Rails action sets before it responds", () => {
  it("sends it from a render with no status and from the implicit render, and leaves a status a response writes alone", async () => {
    expect(statusesByAction(await extractRailsProject(SOURCES))).toEqual({
      index: [404],
      show: [410, 200],
      create: [202],
      update: [200],
      // A local named `response` is some other object.
      destroy: [200],
    });
  });
});
