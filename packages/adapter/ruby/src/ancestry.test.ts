import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { ancestryOf, methodInAncestry } from "./ancestry.js";
import { createConstantFileCache } from "./constantPath.js";
import { readDynamicNames } from "./defineMethod.js";
import {
  collectFileConstants,
  emitConstantBindings,
} from "./facts/constants.js";
import { emitValueFacts } from "./facts/values.js";
import { parseRuby } from "./parser.js";
import { walkDefinitions } from "./scope.js";
import { bindEvaluator, methodDefinitionsIn } from "./values/evaluator.js";

import type { MethodLookup, ReachedBody } from "./ancestry.js";
import type { RbNode } from "./parser.js";

/** What looking `name` up on the first class the source defines comes to, read without touching the disk. */
async function lookup(source: string, name: string): Promise<MethodLookup> {
  const tree = await parseRuby(source);
  const blocks: ReachedBody[] = [];
  const knownClasses = new Set<string>();
  walkDefinitions(tree.rootNode as unknown as RbNode, (info) => {
    knownClasses.add(info.qualifiedName);
    blocks.push({ info, knownClasses, file: "/app/models/subject.rb" });
  });
  const first = blocks[0];
  if (first === undefined) {
    throw new Error("the source defines no class");
  }
  return lookupInRun(
    { "/app/models/subject.rb": source },
    first.info.qualifiedName,
    name,
  );
}

const FOUND = {
  type: "found",
};

const DYNAMIC = {
  type: "unsettled",
  cause: "dynamicDefine",
};

/**
 * The same lookup over a run of several files, with the value facts
 * emitted and bound the way a project run binds them, so a loop over a
 * list another file's method gives back is read here too.
 */
async function lookupInRun(
  files: Record<string, string>,
  className: string,
  name: string,
): Promise<MethodLookup> {
  const db = new Database();
  const parsed: { file: string; root: RbNode }[] = [];
  const definitions = new Map<string, RbNode>();
  const constants = [];
  for (const [file, source] of Object.entries(files)) {
    const root = (await parseRuby(source)).rootNode as unknown as RbNode;
    parsed.push({ file, root });
    emitValueFacts(db, file, root);
    for (const [key, method] of methodDefinitionsIn(file, root)) {
      definitions.set(key, method);
    }
    constants.push(collectFileConstants(file, root));
  }
  emitConstantBindings(db, constants);
  bindEvaluator(db, { files: parsed, definitions });
  const dynamicNames = readDynamicNames(
    db,
    new Map(parsed.map(({ file, root }) => [file, root])),
  );

  const blocks: ReachedBody[] = [];
  const knownClasses = new Set<string>();
  for (const { file, root } of parsed) {
    walkDefinitions(root, (info) => {
      knownClasses.add(info.qualifiedName);
      blocks.push({ info, knownClasses, file });
    });
  }
  const ancestry = await ancestryOf(
    className,
    blocks.filter((block) => block.info.qualifiedName === className),
    {
      root: "/app",
      pathConvention: "railsUnderscore",
      ancestryRootClassNames: ["ActiveRecord::Base"],
      constantFiles: createConstantFileCache(),
      parsedFile: async () => null,
      localDefinition: (qualifiedName) => {
        const found = blocks.filter(
          (block) => block.info.qualifiedName === qualifiedName,
        );
        return found.length === 0 ? null : found;
      },
    },
  );
  return methodInAncestry(ancestry, name, { facts: db, dynamicNames });
}

const BASE = `
class Base
  def expires_in(time)
    time
  end
end
`;

describe("a name a class defines with define_method", () => {
  it("reads a symbol written out", async () => {
    const source = `
class Subject
  define_method(:width) { 1 }
end
`;
    expect(await lookup(source, "width")).toMatchObject(FOUND);
    expect(await lookup(source, "height")).toEqual({ type: "none" });
  });

  it("reads a string written out", async () => {
    const source = `
class Subject
  define_method("width") { 1 }
end
`;
    expect(await lookup(source, "width")).toMatchObject(FOUND);
    expect(await lookup(source, "height")).toEqual({ type: "none" });
  });

  it("reads the elements of a literal array the enclosing each iterates", async () => {
    const source = `
class Subject
  %i(width height).each do |key|
    define_method(key) { 1 }
  end
end
`;
    expect(await lookup(source, "width")).toMatchObject(FOUND);
    expect(await lookup(source, "height")).toMatchObject(FOUND);
    expect(await lookup(source, "initialize")).toEqual({ type: "none" });
  });

  it("reads the elements of a constant the each is called on", async () => {
    const source = `
class Subject
  KEYS = %i(
    width
    height
  ).freeze

  KEYS.each do |key|
    define_method(key) { 1 }
  end
end
`;
    expect(await lookup(source, "width")).toMatchObject(FOUND);
    expect(await lookup(source, "initialize")).toEqual({ type: "none" });
  });

  it("reads the elements of a word array and of an array of symbols", async () => {
    const source = `
class Subject
  %w(width).each { |key| define_method(key) { 1 } }
  [:height].each_with_index { |key, i| define_method(key) { i } }
  [:depth].map { |key| define_method(key) { 1 } }
end
`;
    expect(await lookup(source, "width")).toMatchObject(FOUND);
    expect(await lookup(source, "height")).toMatchObject(FOUND);
    expect(await lookup(source, "depth")).toMatchObject(FOUND);
    expect(await lookup(source, "initialize")).toEqual({ type: "none" });
  });

  it("reads an interpolated symbol built from the element", async () => {
    const source = `
class Subject
  %i(width).each do |key|
    define_method(:"#{key}=") { |value| value }
  end
end
`;
    expect(await lookup(source, "width=")).toMatchObject(FOUND);
    expect(await lookup(source, "width")).toEqual({ type: "none" });
  });

  it("reads a name built from the position each_with_index gives", async () => {
    const source = `
class Subject
  %i(width height).each_with_index do |key, at|
    define_method(:"#{key}_#{at}") { 1 }
  end
end
`;
    expect(await lookup(source, "width_0")).toMatchObject(FOUND);
    expect(await lookup(source, "height_1")).toMatchObject(FOUND);
    expect(await lookup(source, "width_1")).toEqual({ type: "none" });
  });

  it("reads the keys of a hash a two-variable each takes apart", async () => {
    const source = `
class Subject
  { width: 1, height: "tall" }.each do |name, size|
    define_method(name) { size }
  end
end
`;
    expect(await lookup(source, "width")).toMatchObject(FOUND);
    expect(await lookup(source, "height")).toMatchObject(FOUND);
    expect(await lookup(source, "depth")).toEqual({ type: "none" });
  });

  it("reads the first part of each pair in a list, written with or without parentheses", async () => {
    const source = `
class Subject
  [[:width, :w], [:height, :h]].map { |name, short| define_method(name) { short } }
  [[:depth, :d]].each { |(name, short)| define_method("#{short}_#{name}") { 1 } }
end
`;
    expect(await lookup(source, "width")).toMatchObject(FOUND);
    expect(await lookup(source, "height")).toMatchObject(FOUND);
    expect(await lookup(source, "d_depth")).toMatchObject(FOUND);
    expect(await lookup(source, "depth")).toEqual({ type: "none" });
  });

  it("reads a name built from a pair and the position each_with_index gives", async () => {
    const source = `
KINDS = { width: :w, height: :h }.freeze

class Subject
  KINDS.each_with_index do |(name, short), at|
    define_method(:"#{short}#{at}_#{name}") { 1 }
  end
end
`;
    expect(await lookup(source, "w0_width")).toMatchObject(FOUND);
    expect(await lookup(source, "h1_height")).toMatchObject(FOUND);
    expect(await lookup(source, "width")).toEqual({ type: "none" });
  });

  it("reads a name built from the elements of two loops, one inside the other", async () => {
    const source = `
class Subject
  %i(width height).each do |side|
    %i(min max).each do |end_name|
      define_method(:"#{end_name}_#{side}") { 1 }
    end
  end
end
`;
    expect(await lookup(source, "min_width")).toMatchObject(FOUND);
    expect(await lookup(source, "max_height")).toMatchObject(FOUND);
    expect(await lookup(source, "width_min")).toEqual({ type: "none" });
  });

  it("reads only the loops inside the class around a name", async () => {
    const source = `
%i(width).each do |key|
  class Subject
    define_method(key) { 1 }
  end
end
`;
    expect(await lookup(source, "height")).toMatchObject(DYNAMIC);
  });

  it("stops every lookup when one define_method has a name it could not read", async () => {
    const source = `
class Subject
  OTHER_KEYS.each do |key|
    define_method(key) { 1 }
  end
end
`;
    expect(await lookup(source, "width")).toMatchObject(DYNAMIC);
    expect(await lookup(source, "initialize")).toMatchObject(DYNAMIC);
  });

  it("stops every lookup when a define_method is handed no name", async () => {
    const source = `
class Subject
  define_method() { 1 }
end
`;
    expect(await lookup(source, "width")).toMatchObject(DYNAMIC);
  });

  it("stops every lookup when one element of the array is not a literal", async () => {
    const source = `
class Subject
  [:width, OTHER_KEY].each { |key| define_method(key) { 1 } }
end
`;
    expect(await lookup(source, "width")).toMatchObject(DYNAMIC);
    expect(await lookup(source, "initialize")).toMatchObject(DYNAMIC);
  });

  it("stops every lookup when the block around the call is not a loop", async () => {
    const source = `
class Subject
  class_eval do
    define_method(key) { 1 }
  end
end
`;
    expect(await lookup(source, "width")).toMatchObject(DYNAMIC);
  });

  it("keeps a def of the same name, which the reader can follow", async () => {
    const source = `
class Subject
  %i(width).each { |key| define_method(key) { 1 } }

  def width
    2
  end
end
`;
    expect(await lookup(source, "width")).toMatchObject({ type: "found" });
  });

  it("carries on up the ancestry for a name none of them defines", async () => {
    const source = `
class Base
  def width
    1
  end
end

class Subject < Base
  %i(height).each { |key| define_method(key) { 1 } }
end
`;
    const files = { "/app/subject.rb": source };
    expect(await lookupInRun(files, "Subject", "width")).toMatchObject({
      type: "found",
    });
    expect(await lookupInRun(files, "Subject", "height")).toMatchObject(FOUND);
  });

  it("reads a loop over a constant another file defines", async () => {
    const files = {
      "/app/base.rb": BASE,
      "/app/keys.rb": "KEYS = %i[width height].freeze\n",
      "/app/subject.rb": `
class Subject < Base
  KEYS.each do |key|
    define_method(key) { 1 }
  end
end
`,
    };
    expect(await lookupInRun(files, "Subject", "width")).toMatchObject(FOUND);
    expect(await lookupInRun(files, "Subject", "depth")).toEqual({
      type: "none",
    });
  });

  it("reads an interpolated name whose parts another file settles", async () => {
    const files = {
      "/app/base.rb": BASE,
      "/app/prefix.rb": 'PREFIX = "draft"\n',
      "/app/subject.rb": `
class Subject < Base
  define_method(:"#{PREFIX}_state") { 1 }
end
`,
    };
    expect(await lookupInRun(files, "Subject", "draft_state")).toMatchObject(
      FOUND,
    );
    expect(await lookupInRun(files, "Subject", "final_state")).toEqual({
      type: "none",
    });
  });

  it("stops every lookup when nothing in the run settles the name", async () => {
    const files = {
      "/app/base.rb": BASE,
      "/app/subject.rb": `
class Subject < Base
  define_method(chosen_name) { 1 }
end
`,
    };
    expect(await lookupInRun(files, "Subject", "width")).toMatchObject(DYNAMIC);
  });

  it("reads a loop over a list a project method gives back", async () => {
    const files = {
      "/app/base.rb": BASE,
      "/app/settings.rb": `
class Settings
  def self.filters
    %i[latest unread]
  end
end
`,
      "/app/subject.rb": `
class Subject < Base
  Settings.filters.each do |filter|
    define_method(filter) { 1 }
  end
end
`,
    };
    expect(await lookupInRun(files, "Subject", "latest")).toMatchObject(FOUND);
    expect(await lookupInRun(files, "Subject", "expires_in")).toMatchObject({
      type: "found",
    });
  });

  it("reads the memoised list a project method gives back", async () => {
    const files = {
      "/app/base.rb": BASE,
      "/app/settings.rb": `
class Settings
  def self.filters
    @filters ||= %i[latest unread]
  end

  def self.periods
    @@periods ||= %i[daily weekly].freeze
  end
end
`,
      "/app/subject.rb": `
class Subject < Base
  Settings.filters.each do |filter|
    define_method("category_#{filter}") { 1 }
  end

  Settings.periods.each do |period|
    define_method("top_#{period}") { 1 }
  end
end
`,
    };
    expect(
      await lookupInRun(files, "Subject", "category_latest"),
    ).toMatchObject(FOUND);
    expect(await lookupInRun(files, "Subject", "top_daily")).toMatchObject(
      FOUND,
    );
    expect(await lookupInRun(files, "Subject", "expires_in")).toMatchObject({
      type: "found",
    });
  });

  it("stops every lookup when the method gives back something else", async () => {
    const files = {
      "/app/base.rb": BASE,
      "/app/settings.rb": `
class Settings
  def self.filters
    load_filters
  end
end
`,
      "/app/subject.rb": `
class Subject < Base
  Settings.filters.each do |filter|
    define_method(filter) { 1 }
  end
end
`,
    };
    expect(await lookupInRun(files, "Subject", "expires_in")).toMatchObject(
      DYNAMIC,
    );
  });

  it("treats a name read only in part as a pattern and follows it when it is the only match", async () => {
    const source = `
class Base
  def expires_in(time)
    time
  end
end

class Subject < Base
  OTHER_KEYS.each do |key|
    define_method("category_#{key}") { 1 }
  end
end
`;
    const files = { "/app/subject.rb": source };
    expect(
      await lookupInRun(files, "Subject", "category_latest"),
    ).toMatchObject(FOUND);
    expect(await lookupInRun(files, "Subject", "expires_in")).toMatchObject({
      type: "found",
    });
  });

  it("stops with dynamicDefine when a define_method passes a proc without a readable body", async () => {
    const source = `
class Subject
  define_method(:width, handler_proc)
end
`;
    expect(await lookup(source, "width")).toMatchObject(DYNAMIC);
  });

  it("stops with dynamicDefine when two overlapping patterns match the same name", async () => {
    const source = `
class Subject
  OTHER_A.each { |a| define_method("get_#{a}") { 1 } }
  OTHER_B.each { |b| define_method("#{b}_user") { 2 } }
end
`;
    expect(await lookup(source, "get_user")).toMatchObject(DYNAMIC);
    expect(await lookup(source, "get_order")).toMatchObject(FOUND);
  });

  it("stops with dynamicDefine when a subclass pattern overlaps an inherited def", async () => {
    const source = `
class Base
  def category_latest
    1
  end
end

class Subject < Base
  OTHER_KEYS.each { |key| define_method("category_#{key}") { 2 } }
end
`;
    const files = { "/app/subject.rb": source };
    expect(
      await lookupInRun(files, "Subject", "category_latest"),
    ).toMatchObject(DYNAMIC);
    expect(await lookupInRun(files, "Subject", "category_other")).toMatchObject(
      FOUND,
    );
  });

  it("stops with dynamicDefine for two exact definitions, an unreadable pattern body, or overlapping patterns across ancestors", async () => {
    const twoExact = `
class Subject
  define_method(:width) { 1 }
  define_method(:width) { 2 }
end
`;
    expect(await lookup(twoExact, "width")).toMatchObject(DYNAMIC);

    const unreadablePattern = `
class Subject
  OTHER_KEYS.each { |key| define_method("category_#{key}", handler_proc) }
end
`;
    expect(await lookup(unreadablePattern, "category_news")).toMatchObject(
      DYNAMIC,
    );

    const patternVsExact = `
class Base
  define_method(:category_news) { 1 }
end
class Subject < Base
  OTHER_KEYS.each { |key| define_method("category_#{key}") { 2 } }
end
`;
    expect(
      await lookupInRun(
        { "/app/subject.rb": patternVsExact },
        "Subject",
        "category_news",
      ),
    ).toMatchObject(DYNAMIC);

    const patternVsPattern = `
class Base
  OTHER_B.each { |key| define_method("#{key}_news") { 1 } }
end
class Subject < Base
  OTHER_A.each { |key| define_method("category_#{key}") { 2 } }
end
`;
    expect(
      await lookupInRun(
        { "/app/subject.rb": patternVsPattern },
        "Subject",
        "category_news",
      ),
    ).toMatchObject(DYNAMIC);

    const patternWithUnreadAncestor = `
class Subject < ActiveRecord::Base
  include UnreadConcern
  OTHER_KEYS.each { |key| define_method("category_#{key}") { 2 } }
end
`;
    expect(
      await lookupInRun(
        { "/app/subject.rb": patternWithUnreadAncestor },
        "Subject",
        "category_news",
      ),
    ).toMatchObject(FOUND);
  });

  it("stops at an ancestor this run never read, whatever the class defines", async () => {
    const source = `
class Subject
  include Concerns::Sized

  %i(width).each { |key| define_method(key) { 1 } }
end
`;
    expect(await lookup(source, "height")).toMatchObject({
      type: "unsettled",
      cause: "unreadAncestor",
    });
  });
});

/** The file a found method is written in, or what the lookup came to instead. */
async function foundIn(
  files: Record<string, string>,
  className: string,
  name: string,
): Promise<string | MethodLookup> {
  const found = await lookupInRun(files, className, name);
  return found.type === "found" ? found.block.file : found;
}

const TOP_LEVEL_PAGINATION = `
module Pagination
  def page_size
    25
  end
end
`;

describe("a module mixed in by a bare name", () => {
  it("finds a top-level concern included from inside a namespaced class", async () => {
    const files = {
      "/app/pagination.rb": TOP_LEVEL_PAGINATION,
      "/app/reports.rb": `
module Admin
  class ReportsController < Base
    include Pagination
  end
end
`,
      "/app/base.rb": BASE,
    };
    expect(await foundIn(files, "Admin::ReportsController", "page_size")).toBe(
      "/app/pagination.rb",
    );
    expect(await foundIn(files, "Admin::ReportsController", "expires_in")).toBe(
      "/app/base.rb",
    );
  });

  it("takes the module nested closer to the class over a top-level one of the same name", async () => {
    const files = {
      "/app/pagination.rb": TOP_LEVEL_PAGINATION,
      "/app/admin_pagination.rb": `
module Admin
  module Pagination
    def page_size
      100
    end
  end
end
`,
      "/app/reports.rb": `
module Admin
  class ReportsController
    include Pagination
  end
end
`,
    };
    expect(await foundIn(files, "Admin::ReportsController", "page_size")).toBe(
      "/app/admin_pagination.rb",
    );
  });

  it("finds a module given to prepend the same way", async () => {
    const files = {
      "/app/pagination.rb": TOP_LEVEL_PAGINATION,
      "/app/reports.rb": `
module Admin
  class ReportsController
    prepend Pagination

    def page_size
      10
    end
  end
end
`,
    };
    expect(await foundIn(files, "Admin::ReportsController", "page_size")).toBe(
      "/app/pagination.rb",
    );
  });

  it("stops at an unread module under the name the source wrote", async () => {
    const files = {
      "/app/reports.rb": `
module Admin
  class ReportsController
    include Sortable
  end
end
`,
    };
    expect(
      await lookupInRun(files, "Admin::ReportsController", "sort_key"),
    ).toMatchObject({
      type: "unsettled",
      reason: "inherited from Sortable, which this run did not read",
    });
  });

  it("ends the walk at a module that includes one already on the way to it", async () => {
    const files = {
      "/app/first.rb": `
module First
  include Second

  def width
    1
  end
end
`,
      "/app/second.rb": `
module Second
  include First
end
`,
      "/app/subject.rb": `
class Subject
  include First
end
`,
    };
    expect(await foundIn(files, "Subject", "width")).toBe("/app/first.rb");
    expect(await foundIn(files, "Subject", "height")).toEqual({
      type: "none",
    });
  });
});
