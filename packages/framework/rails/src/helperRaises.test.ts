import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { extractRubyProject, findRubyFiles } from "@suss/adapter-ruby";
import { readWrapperMetadata } from "@suss/behavioral-ir";
import { withActiveRecord } from "@suss/framework-activerecord";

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

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function extract(
  sources: Record<string, string> = SOURCES,
): Promise<BehavioralSummary[]> {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), "suss-rails-helper-raises-"),
  );
  tempDirs.push(dir);
  for (const [relative, source] of Object.entries({
    "config/routes.rb": ROUTES,
    ...sources,
  })) {
    const file = path.join(dir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
  }
  const appRoot = path.join(dir, "app");
  const pack = withActiveRecord(
    railsFramework({
      root: appRoot,
      routesFile: path.join(dir, "config/routes.rb"),
    }),
    { storageSystem: "postgresql" },
  );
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
      [404, null],
      ["throw", null],
      [409, "too_many"],
    ]);
  });
});

/** A service whose methods the reach walk reads, each rescuing in a way only the run's facts settle. */
const FINDER = `
class Finder
  def initialize(id)
    @id = id
  end

  def find_lost
    raise Lost if @id == "lost"
    @id
  end

  def kept_in_loop
    error = nil
    [1, 2].each do |_|
      find_lost
    rescue Missing => e
      error ||= e
    end
    raise error if error.present?
  end

  def raised_and_kept
    failure = nil
    begin
      raise Lost if @id == "lost"
    rescue Lost => e
      failure = e
    end
    raise failure if failure
  end

  def listed
    find_lost
  rescue *Listed::LOST
    nil
  end

  def others
    find_lost
  rescue *Listed::OTHERS
    nil
  end
end
`;

describe("a raise under a rescue in a Rails action", () => {
  /** The outcomes of `show` with this body, each marked when a handler around it may catch it. */
  async function showing(body: string): Promise<string[]> {
    const summaries = await extract({
      "app/models/application_record.rb":
        "class ApplicationRecord < ActiveRecord::Base\n  primary_abstract_class\nend\n",
      "app/models/grove.rb": "class Grove < ApplicationRecord\nend\n",
      "app/errors/missing.rb": "class Missing < StandardError; end\n",
      "app/errors/lost.rb": "class Lost < Missing; end\n",
      "app/errors/listed.rb":
        "module Listed\n  LOST = [Lost].freeze\n  OTHERS = [ArgumentError, KeyError].freeze\nend\n",
      "app/errors/shelf.rb":
        "module Shelf\n  class Missing < StandardError; end\n  MISSING = [Missing].freeze\nend\n",
      "app/services/finder.rb": FINDER,
      "app/controllers/application_controller.rb":
        "class ApplicationController < ActionController::API\nend\n",
      "app/controllers/groves_controller.rb": `
class GrovesController < ApplicationController
  rescue_from Missing do
    head :gone
  end

  def show
${body}
  end

  private

  def find_lost
    raise Lost if params[:id] == "lost"
    params[:id]
  end

  def find_or_nil
    find_lost
  rescue Missing
    nil
  end
end
`,
    });
    const show = summaries.find((one) => one.identity.name === "show");
    return (show?.transitions ?? []).map((transition) => {
      const { output } = transition;
      const may = readWrapperMetadata(transition)?.catchUncertain === true;
      const what =
        output.type === "response" && output.statusCode?.type === "literal"
          ? String(output.statusCode.value)
          : output.type;
      return may ? `${what} maybe` : what;
    });
  }

  it.each([
    ["find_lost\nhead :ok", ["200", "throw", "410"]],
    ["find_or_nil\nhead :ok", ["200"]],
    ["find_lost\nhead :ok\nrescue Lost\nhead :conflict", ["200", "409"]],
    ["find_lost\nhead :ok\nrescue Missing\nhead :conflict", ["200", "409"]],
    ["find_lost\nhead :ok\nrescue => e\nhead :conflict", ["200", "409"]],
    [
      "find_lost\nhead :ok\nrescue ArgumentError\nhead :conflict",
      ["200", "409", "throw", "410"],
    ],
    [
      "find_lost\nhead :ok\nrescue Lost => e\nlogger.warn(e)\nraise",
      ["200", "throw", "410"],
    ],
    [
      "find_lost\nhead :ok\nrescue *ERRORS\nhead :conflict",
      ["200", "409", "throw maybe", "410 maybe"],
    ],
    [
      "find_lost\nhead :ok\nrescue *Listed::LOST\nhead :conflict",
      ["200", "409"],
    ],
    [
      "find_lost\nhead :ok\nrescue *Listed::OTHERS\nhead :conflict",
      ["200", "409", "throw", "410"],
    ],
    [
      "find_lost\nhead :ok\nrescue NameError, *Listed::LOST => e\nhead :conflict",
      ["200", "409"],
    ],
    [
      "find_lost\nhead :ok\nrescue *Shelf::MISSING\nhead :conflict",
      ["200", "409", "throw", "410"],
    ],
    [
      "failure = nil\nbegin\nfind_lost\nrescue Lost => e\nfailure = e\nend\nraise failure if failure\nhead :ok",
      ["200", "200", "throw", "throw", "throw", "410"],
    ],
    [
      "error = nil\n[1, 2].each do |id|\nfind_lost\nrescue Missing => e\nerror ||= e\nend\nraise error if error.present?\nhead :ok",
      ["200", "throw", "throw", "410"],
    ],
    [
      "failure = nil\nbegin\nfind_lost\nrescue Lost => e\nfailure = e\nend\nreturn head(:accepted) if params[:quiet]\nraise failure unless failure.nil?\nhead :ok",
      [
        "202",
        "202",
        "200",
        "200",
        "throw",
        "throw",
        "throw maybe",
        "410 maybe",
      ],
    ],
    [
      "failure = nil\nbegin\nfind_lost\nrescue Lost => e\nfailure = e if params[:strict]\nend\nraise failure if failure\nhead :ok",
      ["200", "200", "throw", "throw", "throw maybe", "410 maybe"],
    ],
    [
      "begin\nfind_lost\nrescue Lost => e\nkept = e\nraise kept\nend\nhead :ok",
      ["200", "throw", "throw", "410"],
    ],
    [
      "begin\nfind_lost\nrescue Lost => e\ne = ArgumentError.new\nraise e\nend\nhead :ok",
      ["200", "throw", "410 maybe"],
    ],
    ["(find_lost rescue nil)\nhead :ok", ["200"]],
    ["Finder.new(params[:id]).kept_in_loop\nhead :ok", ["200", "throw", "410"]],
    [
      "Finder.new(params[:id]).raised_and_kept\nhead :ok",
      ["200", "throw", "410"],
    ],
    ["Finder.new(params[:id]).listed\nhead :ok", ["200"]],
    ["Finder.new(params[:id]).others\nhead :ok", ["200", "throw", "410"]],
    ["raise Lost\nrescue Missing\nhead :conflict", ["409"]],
    [
      "raise Lost\nrescue ArgumentError\nhead :conflict",
      ["409", "throw", "410"],
    ],
    ["Grove.find(params[:id])\nhead :ok", ["200", "404"]],
    [
      "Grove.find(params[:id])\nhead :ok\nrescue ActiveRecord::RecordNotFound\nhead :conflict",
      ["200", "409"],
    ],
    [
      "Grove.find(params[:id])\nhead :ok\nrescue ArgumentError\nhead :conflict",
      ["200", "409", "404"],
    ],
    [
      "(Grove.find(params[:id]) rescue nil)\nGrove.find(params[:other])\nhead :ok",
      ["200", "404"],
    ],
  ])("reads %j", async (body, outcomes) => {
    expect(await showing(body)).toEqual(outcomes);
  });
});
