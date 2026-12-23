/**
 * The order a write lists its callbacks in, compared with the order
 * ActiveRecord 8.0.4 ran them in for the same models on SQLite. The
 * models register the later steps first and define the methods in
 * alphabetical order, so only the order they run in gives these lists.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { extractRubyProject, findRubyFiles } from "@suss/adapter-ruby";

import { activeRecordFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const METHODS = [
  "after_create_one",
  "after_destroy_one",
  "after_save_one",
  "after_save_two",
  "after_update_one",
  "after_validation_one",
  "around_create_one",
  "around_destroy_one",
  "around_save_one",
  "around_update_one",
  "before_create_one",
  "before_destroy_first",
  "before_destroy_one",
  "before_save_two",
  "before_update_one",
  "before_validation_one",
  "commit_one",
  "commit_two",
  "put_first_a",
  "put_first_b",
];

const FILES: Readonly<Record<string, string>> = {
  "app/application_record.rb": `class ApplicationRecord < ActiveRecord::Base
  before_save :base_save
  before_validation :base_validation

  def base_save; end
  def base_validation; end
end
`,
  "app/first.rb": `module First
  included do
    before_save :first_concern
  end

  def first_concern; end
end
`,
  "app/second.rb": `module Second
  included do
    before_save :second_concern
  end

  def second_concern; end
end
`,
  "app/story.rb": `class Story < ApplicationRecord
  include First
  include Second
  after_commit :commit_one
  after_commit :commit_two
  after_save :after_save_one, :after_save_two
  after_create :after_create_one
  after_update :after_update_one
  after_destroy :after_destroy_one
  around_create :around_create_one
  before_create :before_create_one
  around_update :around_update_one
  before_update :before_update_one
  around_destroy :around_destroy_one
  before_destroy :before_destroy_one
  before_destroy :before_destroy_first, prepend: true
  around_save :around_save_one
  before_save :before_save_two
  before_save :put_first_a, :put_first_b, prepend: true
  after_validation :after_validation_one
  before_validation :before_validation_one

${METHODS.map((name) => `  def ${name}; end`).join("\n")}
end
`,
  "bin/run.rb": `def creates; Story.create!(title: "a"); end
def updates; Story.find(1).update!(title: "b"); end
def saves; Story.find(1).save!; end
def destroys; Story.find(1).destroy!; end

creates
updates
saves
destroys
`,
};

const BEFORE_THE_WRITE = [
  "base_validation",
  "before_validation_one",
  "after_validation_one",
  "put_first_b",
  "put_first_a",
  "base_save",
  "first_concern",
  "second_concern",
  "around_save_one",
  "before_save_two",
];

/**
 * ActiveRecord ran `commit_two` first here. A Rails app on the defaults of
 * 7.1 or later runs `commit_one` first, and suss lists them as written.
 */
const AFTER_THE_COMMIT = ["commit_one", "commit_two"];

let directory: string;
let summaries: BehavioralSummary[];

beforeAll(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "suss-callback-order-"));
  for (const [file, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    fs.writeFileSync(path.join(directory, file), text);
  }
  ({ summaries } = await extractRubyProject({
    files: findRubyFiles(directory),
    packs: [activeRecordFramework({ storageSystem: "postgresql" })],
    workspaceRoot: directory,
    cacheDir: null,
  }));
});

afterAll(() => {
  fs.rmSync(directory, { recursive: true, force: true });
});

/** What the method calls, without the calls it writes on `Story` itself. */
function callbacksOf(method: string): string[] {
  const unit = summaries.find(({ identity }) => identity.name === method);
  return (unit?.transitions ?? [])
    .flatMap(({ effects }) => effects)
    .flatMap((effect) => (effect.type === "invocation" ? [effect.callee] : []))
    .filter((callee) => !callee.startsWith("Story."));
}

describe("the callbacks a write lists", () => {
  it("come in the order ActiveRecord runs them for a create", () => {
    expect(callbacksOf("creates")).toEqual([
      ...BEFORE_THE_WRITE,
      "around_create_one",
      "before_create_one",
      "after_create_one",
      "after_save_one",
      "after_save_two",
      ...AFTER_THE_COMMIT,
    ]);
  });

  it("come in the order ActiveRecord runs them for an update", () => {
    expect(callbacksOf("updates")).toEqual([
      ...BEFORE_THE_WRITE,
      "around_update_one",
      "before_update_one",
      "after_update_one",
      "after_save_one",
      "after_save_two",
      ...AFTER_THE_COMMIT,
    ]);
  });

  it("have the ones for a create and for an update in one step for a save, which can be either", () => {
    expect(callbacksOf("saves")).toEqual([
      ...BEFORE_THE_WRITE,
      "around_create_one",
      "before_create_one",
      "around_update_one",
      "before_update_one",
      "after_create_one",
      "after_update_one",
      "after_save_one",
      "after_save_two",
      ...AFTER_THE_COMMIT,
    ]);
  });

  it("come in the order ActiveRecord runs them for a destroy", () => {
    expect(callbacksOf("destroys")).toEqual([
      "before_destroy_first",
      "around_destroy_one",
      "before_destroy_one",
      "after_destroy_one",
      ...AFTER_THE_COMMIT,
    ]);
  });
});
