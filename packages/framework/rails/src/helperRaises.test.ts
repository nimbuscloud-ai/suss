import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { extractRubyProject, findRubyFiles } from "@suss/adapter-ruby";
import { readWrapperMetadata } from "@suss/behavioral-ir";

import { railsFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const ROUTES = `
Rails.application.routes.draw do
  resources :groves, only: [:show, :update, :destroy]
end
`;

const SOURCES: Record<string, string> = {
  "app/controllers/application_controller.rb": `
class ApplicationController < ActionController::API
end
`,
  "app/controllers/groves_controller.rb": `
class GrovesController < ApplicationController
  class TooMany < StandardError; end

  rescue_from TooMany, with: :too_many

  def show
    grove = find_grove!
    render json: grove
  end

  def update
    check_count!(params[:count])
    render json: { pruned: true }
  end

  def destroy
    PickService.new.pick(params[:id])
    head :no_content
  end

  private

  def find_grove!
    grove = GROVES[params[:id]]
    raise ActiveRecord::RecordNotFound if grove.nil?

    grove
  end

  def check_count!(count)
    raise TooMany if count.to_i > 32
  end

  def too_many
    head :conflict
  end
end
`,
  "app/services/pick_service.rb": `
class PickService
  def pick(id)
    raise GrovesController::TooMany if id == "picked"
    begin
      raise ArgumentError if id.empty?
    rescue ArgumentError
      nil
    end
    raise ActiveRecord::RecordNotFound if id == "gone"

    id
  end
end
`,
};

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) {
    fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

async function extract(): Promise<BehavioralSummary[]> {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-rails-helper-raises-"));
  for (const [relative, source] of Object.entries({
    "config/routes.rb": ROUTES,
    ...SOURCES,
  })) {
    const file = path.join(dir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
  }
  const appRoot = path.join(dir, "app");
  const pack = railsFramework({
    root: appRoot,
    routesFile: path.join(dir, "config/routes.rb"),
  });
  const { summaries } = await extractRubyProject({
    files: findRubyFiles(appRoot).sort(),
    packs: [pack],
    workspaceRoot: dir,
  });
  return summaries;
}

/** Each outcome of one action as its status or kind, beside the wrapper that added it. */
function outcomesOf(
  summaries: readonly BehavioralSummary[],
  action: string,
): Array<[unknown, string | null]> {
  const found = summaries.find(
    (summary) =>
      summary.kind === "handler" &&
      summary.identity.exportPath?.join(".") === `GrovesController.${action}`,
  );
  expect(found, action).toBeDefined();
  return (found?.transitions ?? []).map((transition) => {
    const { output } = transition;
    return [
      output.type === "response" && output.statusCode?.type === "literal"
        ? output.statusCode.value
        : output.type,
      readWrapperMetadata(transition)?.from?.name ?? null,
    ];
  });
}

describe("a raise in a method a Rails action calls", () => {
  it("sends the status Rails sends for an exception no rescue_from covers", async () => {
    expect(outcomesOf(await extract(), "show")).toEqual([
      [200, null],
      [404, null],
    ]);
  });

  it("sends what the rescue_from handler for its class sends", async () => {
    expect(outcomesOf(await extract(), "update")).toEqual([
      [200, null],
      ["throw", null],
      [409, "too_many"],
    ]);
  });

  it("follows a service the action calls, and leaves out a raise the service rescues", async () => {
    expect(outcomesOf(await extract(), "destroy")).toEqual([
      [204, null],
      ["throw", null],
      [404, null],
      [409, "too_many"],
    ]);
  });
});
