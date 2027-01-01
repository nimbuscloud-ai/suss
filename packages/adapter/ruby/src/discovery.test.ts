import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import {
  graphqlFields,
  graphqlRubyTestPack,
} from "./__fixtures__/graphqlRubyPattern.js";
import {
  controllerActionsPattern,
  railsTestPack,
} from "./__fixtures__/railsControllerPattern.js";
import { createFileCache, discoverUnits } from "./discovery.js";
import { RunExceptions } from "./exceptionClasses.js";
import { parseRuby } from "./parser.js";
import { RunFacts } from "./project.js";

import type { RawBranch } from "@suss/extractor";
import type { Ancestry } from "./ancestry.js";
import type { ControllerActions, ControllerRoute, RubyPack } from "./pack.js";
import type { RbNode } from "./parser.js";

/** For tests that never resolve a `mutation:` or `resolver:` reference, and so never read a file. */
function inMemoryCache(files: Record<string, string> = {}) {
  return createFileCache(
    (source) => parseRuby(source).then((tree) => tree.rootNode),
    (absPath) => files[absPath] ?? null,
  );
}

/** The disk-reading cache the extraction entry point builds, needed by the one-hop tests below. */
function diskCache() {
  return createFileCache(
    (source) => parseRuby(source).then((tree) => tree.rootNode),
    (absPath) =>
      fs.existsSync(absPath) ? fs.readFileSync(absPath, "utf8") : null,
  );
}

const OBJECT_PACK: RubyPack = graphqlRubyTestPack();

/** The pack's camelize option set to false, which reaches the fields and the arguments alike. */
const CAMELIZE_OFF = {
  camelizeDefault: false,
  fields: graphqlFields(["Types::BaseObject"], false),
};

/** The facts a run states for these files, which the declared field reader reads. */
function factsOfFile(
  file: string,
  root: RbNode,
  pack: RubyPack,
  others: Record<string, RbNode> = {},
): Database {
  const run = new RunFacts(new Database(), [pack]);
  for (const [other, otherRoot] of Object.entries(others)) {
    run.addFile(other, otherRoot);
  }
  run.addFile(file, root);
  run.finish();
  return run.db;
}

async function discover(source: string, pack: RubyPack = OBJECT_PACK) {
  const tree = await parseRuby(source);
  const file = "types/campaign_type.rb";
  return discoverUnits(tree.rootNode, {
    packs: [pack],
    filePath: file,
    cache: inMemoryCache(),
    facts: factsOfFile(file, tree.rootNode, pack),
  });
}

describe("discoverUnits: object type fields", () => {
  it("discovers each literal field on a class matching a configured base class", async () => {
    const units = await discover(
      "class Types::CampaignType < Types::BaseObject\n" +
        "  field :id, ID, null: false\n" +
        "  field :name, String, null: true\n" +
        "end\n",
    );
    expect(units.map((u) => u.identity.name)).toEqual([
      "Campaign.id",
      "Campaign.name",
    ]);
    expect(units[0]?.boundaryBinding).toEqual({
      transport: "http-graphql",
      semantics: {
        name: "graphql-resolver",
        typeName: "Campaign",
        fieldName: "id",
      },
      recognition: "graphql-ruby",
    });
    expect(units[0]?.graphqlDeclaredContract).toEqual({
      returnType: { type: "text" },
      args: [],
      provenance: "derived",
      framework: "graphql-ruby",
    });
  });

  it("camelizes a snake_case field symbol into its GraphQL field name", async () => {
    const units = await discover(
      "class Types::MutationType < Types::BaseObject\n" +
        "  field :campaign_update, String, null: true\n" +
        "end\n",
    );
    expect(units[0]?.identity.name).toBe("Mutation.campaignUpdate");
  });

  it("does not discover fields on a class whose superclass isn't configured", async () => {
    const units = await discover(
      "class Types::CampaignType < SomeOtherBase\n" +
        "  field :id, ID, null: false\n" +
        "end\n",
    );
    expect(units).toEqual([]);
  });

  it("discovers fields on a class whose base is two hops away through a project base", async () => {
    const units = await discover(
      "class Types::AdminObject < Types::BaseObject\n" +
        "end\n" +
        "class Types::UserType < Types::AdminObject\n" +
        "  field :id, ID, null: false\n" +
        "end\n",
    );
    expect(units.map((u) => u.identity.name)).toEqual(["User.id"]);
  });

  it("discovers fields on an interface module that mixes in the interface base", async () => {
    const units = await discover(
      "module Types::UserInterface\n" +
        "  include Types::BaseInterface\n" +
        "  field :id, ID, null: false\n" +
        "end\n",
      graphqlRubyTestPack({
        fields: graphqlFields(["Types::BaseObject", "Types::BaseInterface"]),
      }),
    );
    expect(units.map((u) => u.identity.name)).toEqual(["UserInterface.id"]);
  });

  it("does not discover a module that mixes in nothing configured", async () => {
    const units = await discover(
      "module Types::Helpers\n" + "  field :id, ID, null: false\n" + "end\n",
    );
    expect(units).toEqual([]);
  });

  it("does not discover a configured base class as a type of its own", async () => {
    const units = await discover(
      "class Types::BaseObject < GraphQL::Schema::Object\n" +
        "  field :id, ID, null: false\n" +
        "end\n",
    );
    expect(units).toEqual([]);
  });

  it("is transitionless: no branches", async () => {
    const units = await discover(
      "class Types::CampaignType < Types::BaseObject\n" +
        "  field :id, ID, null: false\n" +
        "end\n",
    );
    expect(units[0]?.branches).toEqual([]);
  });

  it("will not call a body absent while a base class it could not read might define one", async () => {
    const units = await discover(
      "class Types::CampaignType < Types::BaseObject\n" +
        "  field :id, ID, null: false\n" +
        "end\n",
    );
    expect(units[0]?.bodyContent).toBeUndefined();
    expect(units[0]?.readings?.[0]).toMatchObject({
      kind: "unreadable",
      reason:
        "This field could be answered by a method inherited from Types::BaseObject, which this run did not read, so whether one exists was not settled here",
    });
  });

  it("abstains on a computed type expression: the field is discovered, but with no declared contract", async () => {
    const units = await discover(
      "class Types::OrganizerType < Types::BaseObject\n" +
        "  field :status, status_label_for(:organizer), null: true\n" +
        "end\n",
    );
    expect(units.map((u) => u.identity.name)).toEqual(["Organizer.status"]);
    expect(units[0]?.graphqlDeclaredContract).toBeUndefined();
  });

  it("abstains on a field name this module can't read, binding it to nothing and saying why", async () => {
    const units = await discover(
      "class Types::CampaignType < Types::BaseObject\n" +
        "  field name_variable, ID, null: false\n" +
        "end\n",
    );
    expect(units.map((u) => u.identity.name)).toEqual([
      "Campaign.name_variable",
    ]);
    expect(units[0]?.boundaryBinding).toBeNull();
    expect(units[0]?.readings?.[0]).toMatchObject({
      kind: "unreadable",
      reason:
        "This field is named by name_variable, which is worked out when the class body runs, so the name the schema exposes it under was not read here",
    });
  });

  it("keeps the last declaration when a field is redefined in the same class body, per graphql-ruby's own last-wins registration", async () => {
    const units = await discover(
      "class Types::CampaignType < Types::BaseObject\n" +
        "  field :name, String, null: true\n" +
        "  field :name, Types::CampaignType, null: true\n" +
        "end\n",
    );
    expect(units.map((u) => u.identity.name)).toEqual(["Campaign.name"]);
    expect(units[0]?.graphqlDeclaredContract?.returnType).toEqual({
      type: "ref",
      name: "Campaign",
    });
  });

  it("resolves a bare scalar name to the project's own class when nesting shadows it, not to the builtin", async () => {
    const units = await discover(
      "module Types\n" +
        "  class ID < Types::BaseObject\n" +
        "    field :value, String, null: true\n" +
        "  end\n" +
        "\n" +
        "  class CampaignType < Types::BaseObject\n" +
        "    field :id, ID, null: false\n" +
        "  end\n" +
        "end\n",
    );
    const campaignId = units.find((u) => u.identity.name === "Campaign.id");
    expect(campaignId?.graphqlDeclaredContract?.returnType).toEqual({
      type: "ref",
      name: "ID",
    });
  });

  it("keeps the enclosing module on the nesting chain when the referencing class's own name is compound", async () => {
    const units = await discover(
      "module Api\n" +
        "  class String < Types::BaseObject\n" +
        "    field :value, String, null: true\n" +
        "  end\n" +
        "\n" +
        "  class Types::CampaignType < Types::BaseObject\n" +
        "    field :name, String, null: true\n" +
        "  end\n" +
        "end\n",
    );
    const campaignName = units.find((u) => u.identity.name === "Campaign.name");
    expect(campaignName?.graphqlDeclaredContract?.returnType).toEqual({
      type: "ref",
      name: "String",
    });
  });
});

describe("discoverUnits: where in a class body the declaration is written", () => {
  const inside = (body: string) =>
    `class Types::CampaignType < Types::BaseObject\n${body}\nend\n`;

  const cases: ReadonlyArray<readonly [string, string]> = [
    ["an if", "  if enabled?\n    field :name, String, null: true\n  end"],
    [
      "the else of an if",
      "  if enabled?\n    nil\n  else\n    field :name, String, null: true\n  end",
    ],
    [
      "an unless",
      "  unless hidden?\n    field :name, String, null: true\n  end",
    ],
    [
      "a case",
      '  case tier\n  when "paid"\n    field :name, String, null: true\n  end',
    ],
    [
      "a do block",
      "  [String].each do |type|\n    field :name, type, null: true\n  end",
    ],
    [
      "a brace block",
      "  [String].each { |type| field :name, type, null: true }",
    ],
    [
      "a begin",
      "  begin\n    field :name, String, null: true\n  rescue StandardError\n    nil\n  end",
    ],
    [
      "a while",
      "  done = false\n  while done == false\n    field :name, String, null: true\n    done = true\n  end",
    ],
    ["a modifier if", "  field :name, String, null: true if enabled?"],
    [
      "a class_eval block",
      "  class_eval do\n    field :name, String, null: true\n  end",
    ],
  ];

  for (const [where, body] of cases) {
    it(`reads a field written inside ${where}`, async () => {
      const units = await discover(inside(body));
      expect(units.map((u) => u.identity.name)).toEqual(["Campaign.name"]);
    });
  }

  it("reads a class written inside an if", async () => {
    const units = await discover(
      "if ENV['SCHEMA'] != 'minimal'\n" +
        "  class Types::CampaignType < Types::BaseObject\n" +
        "    field :name, String, null: true\n" +
        "  end\n" +
        "end\n",
    );
    expect(units.map((u) => u.identity.name)).toEqual(["Campaign.name"]);
  });

  it("reads the method behind a field when the def is written inside an if", async () => {
    const units = await discover(
      inside(
        "  field :name, String, null: true\n" +
          "  if enabled?\n" +
          "    def name\n" +
          "      object.title\n" +
          "    end\n" +
          "  end",
      ),
    );
    expect(units[0]?.bodyContent).toBe("statements");
  });

  it("leaves an argument declared in a field's own block off the class", async () => {
    const units = await discover(
      inside(
        "  field :name, String, null: true do\n" +
          "    argument :locale, String, required: false\n" +
          "  end",
      ),
    );
    expect(units.map((u) => u.identity.name)).toEqual(["Campaign.name"]);
  });

  it("does not read a field declared in a def, which runs when the method is called", async () => {
    const units = await discover(
      inside("  def wire\n    field :name, String, null: true\n  end"),
    );
    expect(units).toEqual([]);
  });
});

// `resolveConstantFile` checks the filesystem before a lookup ever reaches the
// file cache, so these tests have to write their classes to disk.
describe("discoverUnits: mutation: / resolver: one-hop wiring", () => {
  let tmpDir: string;
  let graphqlRoot: string;
  let pack: RubyPack;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-ruby-onehop-"));
    graphqlRoot = path.join(tmpDir, "app", "graphql");
    pack = graphqlRubyTestPack({ root: graphqlRoot });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function write(relPath: string, content: string): void {
    const full = path.join(graphqlRoot, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }

  it("crosses a project base defined in its own file", async () => {
    const base = "class Types::AdminObject < Types::BaseObject\nend\n";
    write("types/admin_object.rb", base);
    const tree = await parseRuby(
      "class Types::UserType < Types::AdminObject\n" +
        "  field :id, ID, null: false\n" +
        "end\n",
    );
    const units = await discoverUnits(tree.rootNode, {
      packs: [pack],
      filePath: "types/user_type.rb",
      cache: diskCache(),
      facts: factsOfFile("types/user_type.rb", tree.rootNode, pack, {
        "types/admin_object.rb": (await parseRuby(base)).rootNode,
      }),
    });
    expect(units.map((u) => u.identity.name)).toEqual(["User.id"]);
  });

  it("reads the referenced mutation class's own fields as the payload record", async () => {
    write(
      "mutations/campaign_update.rb",
      "class Mutations::CampaignUpdate < Mutations::BaseMutation\n" +
        "  argument :campaign_id, ID, required: true\n" +
        "  field :campaign, Types::CampaignType, null: true\n" +
        "  field :errors, [String], null: false\n" +
        "end\n",
    );
    const tree = await parseRuby(
      "class Types::MutationType < Types::BaseObject\n" +
        "  field :campaign_update, mutation: Mutations::CampaignUpdate\n" +
        "end\n",
    );
    const units = await discoverUnits(tree.rootNode, {
      packs: [pack],
      filePath: "types/mutation_type.rb",
      cache: diskCache(),
      facts: factsOfFile("types/mutation_type.rb", tree.rootNode, pack),
    });

    expect(units[0]?.identity.name).toBe("Mutation.campaignUpdate");
    expect(units[0]?.graphqlDeclaredContract).toEqual({
      returnType: {
        type: "record",
        properties: {
          campaign: { type: "ref", name: "Campaign" },
          errors: { type: "array", items: { type: "text" } },
        },
      },
      args: [{ name: "campaignId", type: { type: "text" }, required: true }],
      provenance: "derived",
      framework: "graphql-ruby",
    });
    expect(units[0]?.parameters).toEqual([
      { name: "campaignId", position: 0, role: "args", typeText: "ID" },
    ]);
  });

  it("wraps a RelayClassicMutation's arguments into one input argument on the wire", async () => {
    write(
      "mutations/base_mutation.rb",
      "class Mutations::BaseMutation < GraphQL::Schema::RelayClassicMutation\nend\n",
    );
    write(
      "mutations/campaign_update.rb",
      "class Mutations::CampaignUpdate < Mutations::BaseMutation\n" +
        "  argument :campaign_id, ID, required: true\n" +
        "  argument :name, String, required: false\n" +
        "  field :campaign, Types::CampaignType, null: true\n" +
        "end\n",
    );
    const tree = await parseRuby(
      "class Types::MutationType < Types::BaseObject\n" +
        "  field :campaign_update, mutation: Mutations::CampaignUpdate\n" +
        "end\n",
    );
    const units = await discoverUnits(tree.rootNode, {
      packs: [pack],
      filePath: "types/mutation_type.rb",
      cache: diskCache(),
      facts: factsOfFile("types/mutation_type.rb", tree.rootNode, pack),
    });

    expect(units[0]?.graphqlDeclaredContract?.args).toEqual([
      {
        name: "input",
        required: true,
        type: {
          type: "record",
          properties: {
            campaignId: { type: "text" },
            name: {
              type: "union",
              variants: [{ type: "text" }, { type: "undefined" }],
            },
            clientMutationId: {
              type: "union",
              variants: [{ type: "text" }, { type: "undefined" }],
            },
          },
        },
      },
    ]);
    // The library unwraps input before calling resolve, so the
    // method's parameters follow the declared arguments.
    expect(units[0]?.parameters).toEqual([
      { name: "campaignId", position: 0, role: "args", typeText: "ID" },
      { name: "name", position: 1, role: "args", typeText: "String" },
    ]);
  });

  it("keeps a plain Mutation's arguments flat on the wire", async () => {
    write(
      "mutations/base_mutation.rb",
      "class Mutations::BaseMutation < GraphQL::Schema::Mutation\nend\n",
    );
    write(
      "mutations/campaign_update.rb",
      "class Mutations::CampaignUpdate < Mutations::BaseMutation\n" +
        "  argument :campaign_id, ID, required: true\n" +
        "  field :campaign, Types::CampaignType, null: true\n" +
        "end\n",
    );
    const tree = await parseRuby(
      "class Types::MutationType < Types::BaseObject\n" +
        "  field :campaign_update, mutation: Mutations::CampaignUpdate\n" +
        "end\n",
    );
    const units = await discoverUnits(tree.rootNode, {
      packs: [pack],
      filePath: "types/mutation_type.rb",
      cache: diskCache(),
      facts: factsOfFile("types/mutation_type.rb", tree.rootNode, pack),
    });

    expect(units[0]?.graphqlDeclaredContract?.args).toEqual([
      { name: "campaignId", type: { type: "text" }, required: true },
    ]);
  });

  it("reads the referenced resolver class's own type call as the return shape", async () => {
    write(
      "queries/campaign_query.rb",
      "class Queries::CampaignQuery < Queries::BaseQuery\n" +
        "  argument :campaign_id, ID, required: true\n" +
        "  type Types::CampaignType, null: true\n" +
        "end\n",
    );
    const tree = await parseRuby(
      "class Types::QueryType < Types::BaseObject\n" +
        "  field :campaign, resolver: Queries::CampaignQuery\n" +
        "end\n",
    );
    const units = await discoverUnits(tree.rootNode, {
      packs: [pack],
      filePath: "types/query_type.rb",
      cache: diskCache(),
      facts: factsOfFile("types/query_type.rb", tree.rootNode, pack),
    });

    expect(units[0]?.identity.name).toBe("Query.campaign");
    expect(units[0]?.graphqlDeclaredContract).toEqual({
      returnType: { type: "ref", name: "Campaign" },
      args: [{ name: "campaignId", type: { type: "text" }, required: true }],
      provenance: "derived",
      framework: "graphql-ruby",
    });
  });

  it("finds a resolver class written as a bare name the way Ruby looks it up", async () => {
    write(
      "campaign_query.rb",
      "class CampaignQuery < Queries::BaseQuery\n" +
        "  type Types::CampaignType, null: true\n" +
        "end\n",
    );
    const tree = await parseRuby(
      "class Types::QueryType < Types::BaseObject\n" +
        "  field :campaign, resolver: CampaignQuery\n" +
        "end\n",
    );
    const units = await discoverUnits(tree.rootNode, {
      packs: [pack],
      filePath: "types/query_type.rb",
      cache: diskCache(),
      facts: factsOfFile("types/query_type.rb", tree.rootNode, pack),
    });
    expect(units[0]?.graphqlDeclaredContract?.returnType).toEqual({
      type: "ref",
      name: "Campaign",
    });
  });

  it("defaults a graphql-ruby argument to required when the keyword is absent", async () => {
    write(
      "queries/campaign_query.rb",
      "class Queries::CampaignQuery < Queries::BaseQuery\n" +
        "  argument :campaign_id, ID\n" +
        "  type Types::CampaignType, null: true\n" +
        "end\n",
    );
    const tree = await parseRuby(
      "class Types::QueryType < Types::BaseObject\n" +
        "  field :campaign, resolver: Queries::CampaignQuery\n" +
        "end\n",
    );
    const units = await discoverUnits(tree.rootNode, {
      packs: [pack],
      filePath: "types/query_type.rb",
      cache: diskCache(),
      facts: factsOfFile("types/query_type.rb", tree.rootNode, pack),
    });
    expect(units[0]?.graphqlDeclaredContract?.args).toEqual([
      { name: "campaignId", type: { type: "text" }, required: true },
    ]);
  });

  it("abstains when the referenced file doesn't exist at the conventional path", async () => {
    const tree = await parseRuby(
      "class Types::MutationType < Types::BaseObject\n" +
        "  field :campaign_update, mutation: Mutations::CampaignUpdate\n" +
        "end\n",
    );
    const units = await discoverUnits(tree.rootNode, {
      packs: [pack],
      filePath: "types/mutation_type.rb",
      cache: diskCache(),
      facts: factsOfFile("types/mutation_type.rb", tree.rootNode, pack),
    });
    expect(units[0]?.identity.name).toBe("Mutation.campaignUpdate");
    expect(units[0]?.graphqlDeclaredContract).toBeUndefined();
  });

  it("abstains when the referenced file exists but names no matching class", async () => {
    write("mutations/campaign_update.rb", "class SomethingElse\nend\n");
    const tree = await parseRuby(
      "class Types::MutationType < Types::BaseObject\n" +
        "  field :campaign_update, mutation: Mutations::CampaignUpdate\n" +
        "end\n",
    );
    const units = await discoverUnits(tree.rootNode, {
      packs: [pack],
      filePath: "types/mutation_type.rb",
      cache: diskCache(),
      facts: factsOfFile("types/mutation_type.rb", tree.rootNode, pack),
    });
    expect(units[0]?.graphqlDeclaredContract).toBeUndefined();
  });

  it("merges fields across a mutation class reopened in two separate blocks, rather than the second overwriting the first", async () => {
    write(
      "mutations/campaign_update.rb",
      "class Mutations::CampaignUpdate < Mutations::BaseMutation\n" +
        "  argument :campaign_id, ID, required: true\n" +
        "  field :campaign, Types::CampaignType, null: true\n" +
        "end\n" +
        "\n" +
        "# Reopened, ordinary Ruby: a later block still contributes fields\n" +
        "# to the same class rather than replacing the first block outright.\n" +
        "class Mutations::CampaignUpdate < Mutations::BaseMutation\n" +
        "  field :errors, [String], null: false\n" +
        "end\n",
    );
    const tree = await parseRuby(
      "class Types::MutationType < Types::BaseObject\n" +
        "  field :campaign_update, mutation: Mutations::CampaignUpdate\n" +
        "end\n",
    );
    const units = await discoverUnits(tree.rootNode, {
      packs: [pack],
      filePath: "types/mutation_type.rb",
      cache: diskCache(),
      facts: factsOfFile("types/mutation_type.rb", tree.rootNode, pack),
    });

    expect(units[0]?.graphqlDeclaredContract?.returnType).toEqual({
      type: "record",
      properties: {
        campaign: { type: "ref", name: "Campaign" },
        errors: { type: "array", items: { type: "text" } },
      },
    });
    expect(units[0]?.graphqlDeclaredContract?.args).toEqual([
      { name: "campaignId", type: { type: "text" }, required: true },
    ]);
  });
});

describe("discoverUnits: camelize", () => {
  it("camelizes a field's name by default, graphql-ruby's own default", async () => {
    const units = await discover(
      "class Types::MutationType < Types::BaseObject\n" +
        "  field :campaign_update, String, null: true\n" +
        "end\n",
    );
    expect(units[0]?.identity.name).toBe("Mutation.campaignUpdate");
  });

  it("leaves a field's name as written when that one call passes camelize: false", async () => {
    const units = await discover(
      "class Types::MutationType < Types::BaseObject\n" +
        "  field :campaign_update, String, null: true, camelize: false\n" +
        "end\n",
    );
    expect(units[0]?.identity.name).toBe("Mutation.campaign_update");
  });

  it("leaves every field's name as written when the pack's own camelize option is false", async () => {
    const pack: RubyPack = graphqlRubyTestPack(CAMELIZE_OFF);
    const units = await discover(
      "class Types::MutationType < Types::BaseObject\n" +
        "  field :campaign_update, String, null: true\n" +
        "end\n",
      pack,
    );
    expect(units[0]?.identity.name).toBe("Mutation.campaign_update");
  });

  it("a field's own camelize: true overrides the pack's false default for that one name", async () => {
    const pack: RubyPack = graphqlRubyTestPack(CAMELIZE_OFF);
    const units = await discover(
      "class Types::MutationType < Types::BaseObject\n" +
        "  field :campaign_update, String, null: true, camelize: true\n" +
        "end\n",
      pack,
    );
    expect(units[0]?.identity.name).toBe("Mutation.campaignUpdate");
  });

  it("also applies to an argument name read from a one-hop referenced class", async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "suss-ruby-camelize-"),
    );
    const graphqlRoot = path.join(tmpDir, "app", "graphql");
    const mutationsDir = path.join(graphqlRoot, "mutations");
    fs.mkdirSync(mutationsDir, { recursive: true });
    fs.writeFileSync(
      path.join(mutationsDir, "campaign_update.rb"),
      "class Mutations::CampaignUpdate < Mutations::BaseMutation\n" +
        "  argument :campaign_id, ID, required: true, camelize: false\n" +
        "  field :campaign, Types::CampaignType, null: true\n" +
        "end\n",
    );
    const pack: RubyPack = graphqlRubyTestPack({ root: graphqlRoot });
    const tree = await parseRuby(
      "class Types::MutationType < Types::BaseObject\n" +
        "  field :campaign_update, mutation: Mutations::CampaignUpdate\n" +
        "end\n",
    );
    const units = await discoverUnits(tree.rootNode, {
      packs: [pack],
      filePath: "types/mutation_type.rb",
      cache: diskCache(),
      facts: factsOfFile("types/mutation_type.rb", tree.rootNode, pack),
    });

    expect(units[0]?.graphqlDeclaredContract?.args).toEqual([
      { name: "campaign_id", type: { type: "text" }, required: true },
    ]);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

const ROUTES_BY_ACTION: Record<string, ControllerRoute[]> = {
  index: [{ method: "get", path: "/orders" }],
  update: [
    { method: "PATCH", path: "/orders/:id" },
    { method: "PUT", path: "/orders/:id" },
  ],
};

describe("discoverUnits: controller actions", () => {
  const ROUTED_PACK: RubyPack = railsTestPack({
    routesFor: (controllerQualifiedName, actionName) => {
      if (controllerQualifiedName !== "OrdersController") {
        return [];
      }
      return ROUTES_BY_ACTION[actionName] ?? [];
    },
  });

  async function discoverActions(
    source: string,
    pack: RubyPack = ROUTED_PACK,
    exceptions?: RunExceptions,
  ) {
    const tree = await parseRuby(source);
    return discoverUnits(tree.rootNode, {
      packs: [pack],
      filePath: "controllers/orders_controller.rb",
      cache: inMemoryCache(),
      exceptions,
    });
  }

  it("reads a status sent through a helper an inherited filter or the action calls", async () => {
    const pack = railsTestPack({
      routesFor: () => [],
      filters: [
        {
          name: "before_action",
          methodFrom: "argument",
          actionKeywords: { include: "only", exclude: "except" },
        },
      ],
      responseStatusCalls: [{ name: "render", statusKeyword: "status" }],
      statusCodeNames: { unauthorized: 401, not_found: 404 },
    });
    const units = await discoverActions(
      [
        "module ErrorRendering",
        "  def render_unauthorized(message)",
        "    render json: { error: message }, status: :unauthorized",
        "  end",
        "  def render_error(status)",
        "    render json: {}, status: status",
        "  end",
        "  def render_report",
        "    render json: {}",
        "  end",
        "end",
        "class ApiController < ApplicationController",
        "  include ErrorRendering",
        "  before_action :authenticate!",
        "  def authenticate!",
        "    render_unauthorized('no token') && return if token.blank?",
        "  end",
        "end",
        "class OrdersController < ApiController",
        "  def index",
        "    return render_error(404) if missing?",
        "    render_report",
        "  end",
        "end",
      ].join("\n"),
      pack,
    );
    const statuses = (name: string) =>
      units
        .find((unit) => unit.identity.name === name)
        ?.branches.map((branch) => {
          const reading = branch.statusCodeReading?.reading;
          return reading?.kind === "written"
            ? reading.value
            : `${branch.terminal.kind} ${reading?.kind ?? ""}`;
        });
    expect(statuses("authenticate!")).toEqual([401, "delegate "]);
    expect(statuses("index")).toEqual([404, 200]);
  });

  it("binds a helper's keyword or optional status to what the call passes, or else to its default", async () => {
    const pack = railsTestPack({
      routesFor: () => [],
      responseStatusCalls: [
        { name: "redirect_to", statusKeyword: "status" },
        { name: "head", statusArgument: 0 },
      ],
      statusCodeNames: {
        found: 302,
        see_other: 303,
        unprocessable_entity: 422,
      },
    });
    const units = await discoverActions(
      [
        "class OrdersController < ApplicationController",
        "  def index",
        "    return go_back(orders_path) if done?",
        "    return go_back(orders_path, status: :see_other) if moved?",
        "    refuse",
        "  end",
        "  private",
        "  def go_back(url, status: :found)",
        "    redirect_to url, status: status",
        "  end",
        "  def refuse(status = :unprocessable_entity)",
        "    head status",
        "  end",
        "end",
      ].join("\n"),
      pack,
    );
    const index = units.find((unit) => unit.identity.name === "index");
    expect(
      index?.branches.map((branch) => {
        const reading = branch.statusCodeReading?.reading;
        return reading?.kind === "written" ? reading.value : reading?.kind;
      }),
    ).toEqual([302, 303, 422]);
  });

  it("splits an action at a helper that responds on some of its paths and returns on the rest", async () => {
    const pack = railsTestPack({
      routesFor: () => [],
      responseStatusCalls: [{ name: "render", statusKeyword: "status" }],
      statusCodeNames: { forbidden: 403, unprocessable_entity: 422 },
    });
    const units = await discoverActions(
      [
        "class SearchController < ApplicationController",
        "  def index",
        "    @result = search('all')",
        "  end",
        "  def show",
        "    check_owner(current_user)",
        "    return head(:gone) if gone?",
        "    @result = search('one')",
        "  end",
        "  private",
        "  def search(kind)",
        "    SearchService.new(kind).perform",
        "  rescue ArgumentError => e",
        "    render json: { error: e.message }, status: :unprocessable_entity",
        "  end",
        "  def check_owner(user)",
        "    render json: {}, status: :forbidden unless user.owner?",
        "  end",
        "end",
      ].join("\n"),
      pack,
    );
    const outcomes = (name: string) =>
      units
        .find((unit) => unit.identity.name === name)
        ?.branches.map((branch) => {
          const reading = branch.statusCodeReading?.reading;
          const status =
            reading?.kind === "written" ? reading.value : reading?.kind;
          const when = branch.conditions.map(
            (one) =>
              `${one.polarity === "negative" ? "!" : ""}${one.sourceText}`,
          );
          return `${status} @${branch.location.start} [${when.join(" & ")}]`;
        });
    expect(outcomes("index")).toEqual(["422 @3 [catch]", "absent @2 []"]);
    expect(outcomes("show")).toEqual([
      "403 @6 [!user.owner?]",
      "422 @8 [!gone? & user.owner? & catch]",
      "absent @7 [gone? & user.owner?]",
      "absent @5 [!gone? & user.owner?]",
    ]);
    expect(
      units
        .find((unit) => unit.identity.name === "show")
        ?.branches[0]?.conditions.at(-1)?.structured,
    ).toBeNull();
  });

  it("renders once on each path past a helper called under a guard at the end of the action", async () => {
    const pack = railsTestPack({
      routesFor: () => [],
      responseStatusCalls: [{ name: "render", statusKeyword: "status" }],
      statusCodeNames: { forbidden: 403 },
    });
    const units = await discoverActions(
      [
        "class OrdersController < ApplicationController",
        "  def edit",
        "    check_owner(current_user) if strict?",
        "  end",
        "  private",
        "  def check_owner(user)",
        "    render json: {}, status: :forbidden unless user.owner?",
        "  end",
        "end",
      ].join("\n"),
      pack,
    );
    const edit = units.find((unit) => unit.identity.name === "edit");
    expect(
      edit?.branches.map((branch) => {
        const reading = branch.statusCodeReading?.reading;
        const status =
          reading?.kind === "written" ? reading.value : reading?.kind;
        const when = branch.conditions.map(
          (one) => `${one.polarity === "negative" ? "!" : ""}${one.sourceText}`,
        );
        return `${status} [${when.join(" & ")}] ${branch.isDefault ? "default" : ""}`;
      }),
    ).toEqual([
      "403 [strict? & !user.owner?] ",
      "absent [strict? & user.owner?] ",
      "absent [!strict?] default",
    ]);
  });

  describe("an action that asks whether it already responded", () => {
    const pack = railsTestPack({
      routesFor: () => [],
      responseStatusCalls: [
        { name: "render", statusKeyword: "status" },
        { name: "head", statusArgument: 0 },
      ],
      statusCodeNames: { forbidden: 403, created: 201, gone: 410 },
      respondedQuery: "performed?",
    });
    const helpers = [
      "  private",
      "  def check_owner",
      "    render json: {}, status: :forbidden unless owner?",
      "  end",
      "  def deny",
      "    head :gone",
      "  end",
      "end",
    ];
    async function outcomesOf(action: readonly string[]) {
      const units = await discoverActions(
        [
          "class OrdersController < ApplicationController",
          "  def create",
          ...action,
          "  end",
          ...helpers,
        ].join("\n"),
        pack,
      );
      return units
        .find((unit) => unit.identity.name === "create")
        ?.branches.map((branch) => {
          const reading = branch.statusCodeReading?.reading;
          const status =
            reading?.kind === "written" ? reading.value : reading?.kind;
          const when = branch.conditions.map(
            (one) =>
              `${one.polarity === "negative" ? "!" : ""}${one.sourceText}${one.neverHolds === undefined ? "" : " (never)"}`,
          );
          return `${status} @${branch.location.start} [${when.join(" & ")}]`;
        });
    }

    it("never takes `return if performed?` after a helper that responds on some of its paths", async () => {
      expect(
        await outcomesOf([
          "    check_owner",
          "    return if performed?",
          "    head :created",
        ]),
      ).toEqual([
        "403 @3 [!owner?]",
        "201 @5 [!performed? & owner?]",
        "absent @4 [performed? (never) & owner?]",
      ]);
    });

    it("never takes `head :forbidden and return if performed?` after such a helper", async () => {
      expect(
        await outcomesOf([
          "    check_owner",
          "    head :forbidden and return if performed?",
          "    head :created",
        ]),
      ).toEqual([
        "403 @3 [!owner?]",
        "403 @4 [performed? (never) & owner?]",
        "201 @5 [!performed? & owner?]",
      ]);
    });

    it("reads nothing past a helper that responds on every path", async () => {
      expect(
        await outcomesOf([
          "    deny",
          "    return if performed?",
          "    head :created",
        ]),
      ).toEqual(["410 @3 []"]);
    });
  });

  it("keeps a raise of a class the run did not read as a throw a StandardError handler may catch", async () => {
    const pack = railsTestPack({
      routesFor: () => [],
      filters: [
        { name: "rescue_from", methodFrom: "withKeyword", onThrow: true },
      ],
      responseStatusCalls: [{ name: "head", statusArgument: 0 }],
    });
    const units = await discoverActions(
      [
        "class OrdersController < ApplicationController",
        "  rescue_from StandardError, with: :fail_safe",
        "  def index",
        "    raise Gatekeeper::AccessDenied if locked?",
        "    head :ok",
        "  end",
        "  def fail_safe",
        "    head 500",
        "  end",
        "end",
      ].join("\n"),
      pack,
    );
    const index = units.find((unit) => unit.identity.name === "index");
    expect(
      index?.branches.map((branch) => [
        branch.terminal.kind,
        branch.terminal.exceptionType,
        branch.terminal.exceptionAncestry ?? null,
      ]),
    ).toEqual([
      ["response", null, null],
      [
        "throw",
        "Gatekeeper::AccessDenied",
        { ancestors: ["Exception"], incomplete: true },
      ],
    ]);
    expect(index?.wrappers).toEqual([
      {
        file: "controllers/orders_controller.rb",
        name: "fail_safe",
        onThrow: true,
        catches: ["StandardError"],
        mayCatchUnreadClasses: true,
        catchesAncestry: {
          StandardError: {
            ancestors: ["Exception"],
            subclassesFrom: { from: "anyLibrary" },
          },
        },
      },
    ]);
  });

  it("ends a path at a raise with the class it raises, and lists the classes each handler catches", async () => {
    const libraryExceptions = {
      "Store::NotFound": { status: 404, ancestors: ["StandardError"] },
    };
    const pack = railsTestPack({
      routesFor: () => [],
      filters: [
        {
          name: "before_action",
          methodFrom: "argument",
          actionKeywords: { include: "only", exclude: "except" },
        },
        { name: "rescue_from", methodFrom: "withKeyword", onThrow: true },
      ],
      responseStatusCalls: [{ name: "head", statusArgument: 0 }],
      statusCodeNames: { forbidden: 403, gone: 410 },
      libraryExceptions,
    });
    // What a run reads of the class the file defines.
    const exceptions = new RunExceptions(
      new Map<string, Ancestry>([
        [
          "OrdersController::Locked",
          [
            { type: "bodies", name: "OrdersController::Locked", blocks: [] },
            { type: "unfollowed", name: "StandardError" },
          ],
        ],
      ]),
      libraryExceptions,
    );
    const units = await discoverActions(
      [
        "class OrdersController < ApplicationController",
        "  class Locked < StandardError; end",
        "  before_action :check_token",
        "  rescue_from Locked, with: :refuse",
        "  rescue_from(*NETWORK_ERRORS, with: :unavailable)",
        "  def index",
        "    raise Locked if locked?",
        "    raise Store::NotFound unless found?",
        "    raise Exception if broken?",
        "    raise error_for(params) if odd?",
        "    head :ok",
        "  end",
        "  def check_token",
        '    raise "no token" unless token',
        "  end",
        "  def refuse",
        "    head :forbidden",
        "  end",
        "  def unavailable",
        "    head :gone",
        "  end",
        "end",
      ].join("\n"),
      pack,
      exceptions,
    );
    const ends = (name: string) =>
      units
        .find((unit) => unit.identity.name === name)
        ?.branches.map((branch) => [
          branch.terminal.kind,
          branch.terminal.exceptionType ??
            (branch.terminal.statusCode as { value?: number } | null)?.value ??
            null,
          branch.terminal.exceptionAncestry ?? null,
        ]);
    const notFound = ["throw", "Store::NotFound"];
    expect(ends("index")).toEqual([
      ["response", null, null],
      [
        "throw",
        "OrdersController::Locked",
        { ancestors: ["StandardError", "Exception"], incomplete: false },
      ],
      [...notFound, { ancestors: ["StandardError"], incomplete: false }],
      ["throw", "Exception", { ancestors: [], incomplete: false }],
      ["throw", null, null],
    ]);
    expect(ends("check_token")).toEqual([
      ["delegate", null, null],
      [
        "throw",
        "RuntimeError",
        {
          ancestors: ["StandardError", "Exception"],
          incomplete: false,
        },
      ],
    ]);
    const index = units.find((unit) => unit.identity.name === "index");
    expect(
      index?.wrappers?.filter((reference) => reference.onThrow === true),
    ).toEqual([
      {
        file: "controllers/orders_controller.rb",
        name: "unavailable",
        onThrow: true,
        catches: [],
        mayCatchAny: true,
      },
      {
        file: "controllers/orders_controller.rb",
        name: "refuse",
        onThrow: true,
        catches: ["OrdersController::Locked"],
        catchesAncestry: {
          "OrdersController::Locked": {
            ancestors: ["StandardError", "Exception"],
          },
        },
      },
    ]);
  });

  it("leaves a helper's status unread when the call passes one that does not settle", async () => {
    const pack = railsTestPack({
      routesFor: () => [],
      responseStatusCalls: [{ name: "render", statusKeyword: "status" }],
    });
    const units = await discoverActions(
      [
        "class OrdersController < ApplicationController",
        "  def index",
        "    render_error(lookup_status)",
        "  end",
        "  private",
        "  def render_error(status)",
        "    render json: {}, status: status",
        "  end",
        "end",
      ].join("\n"),
      pack,
    );
    const index = units.find((unit) => unit.identity.name === "index");
    expect(
      index?.branches.map((branch) => branch.statusCodeReading?.reading.kind),
    ).toEqual(["unreadable"]);
  });

  it("claims a status written `x || n` only when x reads as absent", async () => {
    const pack = railsTestPack({
      routesFor: () => [],
      responseStatusCalls: [{ name: "head", statusArgument: 0 }],
    });
    const units = await discoverActions(
      [
        "class OrdersController < ApplicationController",
        "  def index",
        "    return head(lookup_status || 500) if failed?",
        "    return render_error(message: 'gone', status: 410) if gone?",
        "    head(nil || 404)",
        "  end",
        "  private",
        "  def render_error(arg)",
        "    status = arg[:status] || 500",
        "    head status",
        "  end",
        "end",
      ].join("\n"),
      pack,
    );
    const index = units.find((unit) => unit.identity.name === "index");
    expect(
      index?.branches.map((branch) => {
        const reading = branch.statusCodeReading?.reading;
        return reading?.kind === "written" ? reading.value : reading?.kind;
      }),
    ).toEqual(["unreadable", "unreadable", 404]);
  });

  it("discovers every instance method a controller defines directly, routed or not", async () => {
    const units = await discoverActions(
      "class OrdersController < ApplicationController\n" +
        "  def index\n" +
        "  end\n" +
        "  def preview\n" +
        "  end\n" +
        "end\n",
    );
    expect(units.map((u) => u.identity.name)).toEqual(["index", "preview"]);
  });

  it("binds a routed action with restBinding, at what routesFor gives it", async () => {
    const units = await discoverActions(
      "class OrdersController < ApplicationController\n" +
        "  def index\n" +
        "  end\n" +
        "end\n",
    );
    expect(units[0]?.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/orders" },
      recognition: "rails",
    });
  });

  it("gives an action routed twice one unit per route", async () => {
    const units = await discoverActions(
      "class OrdersController < ApplicationController\n" +
        "  def update\n" +
        "  end\n" +
        "end\n",
    );
    expect(units.map((u) => u.boundaryBinding?.semantics)).toEqual([
      { name: "rest", method: "PATCH", path: "/orders/:id" },
      { name: "rest", method: "PUT", path: "/orders/:id" },
    ]);
  });

  it("discovers an action routesFor gives no route, with no boundary binding", async () => {
    const units = await discoverActions(
      "class OrdersController < ApplicationController\n" +
        "  def preview\n" +
        "  end\n" +
        "end\n",
    );
    expect(units[0]?.boundaryBinding).toBeNull();
  });

  it("does not discover methods on a class whose ancestry does not reach a configured base", async () => {
    const units = await discoverActions(
      "class OrdersController < SomeOtherBase\n" +
        "  def index\n" +
        "  end\n" +
        "end\n",
    );
    expect(units).toEqual([]);
  });

  it("discovers a controller reaching a configured base through a project base two hops away", async () => {
    const units = await discoverActions(
      "class ApiController < ApplicationController\n" +
        "end\n" +
        "class OrdersController < ApiController\n" +
        "  def index\n" +
        "  end\n" +
        "end\n",
    );
    expect(units.map((u) => u.identity.name)).toEqual(["index"]);
  });

  it("discovers a controller extending the library's own root directly, with no project base between", async () => {
    const units = await discoverActions(
      "class HealthController < ActionController::Base\n" +
        "  def show\n" +
        "  end\n" +
        "end\n",
    );
    expect(units.map((u) => u.identity.name)).toEqual(["show"]);
  });

  it("reaches a project base whose file is at the path a registered acronym gives it", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-ruby-acronym-"));
    const baseDir = path.join(tmpDir, "activitypub");
    fs.mkdirSync(baseDir, { recursive: true });
    fs.writeFileSync(
      path.join(baseDir, "base_controller.rb"),
      "class ActivityPub::BaseController < ApplicationController\nend\n",
    );
    const source =
      "class ActivityPub::InboxesController < ActivityPub::BaseController\n" +
      "  def create\n" +
      "  end\n" +
      "end\n";
    const discoverWith = async (acronyms: string[]) => {
      const tree = await parseRuby(source);
      return discoverUnits(tree.rootNode, {
        packs: [railsTestPack({ root: tmpDir, acronyms })],
        filePath: "activitypub/inboxes_controller.rb",
        cache: diskCache(),
      });
    };

    const withAcronym = await discoverWith(["ActivityPub"]);
    expect(withAcronym.map((u) => u.identity.name)).toEqual(["create"]);
    // Without it the base is looked for under activity_pub/, where nothing is.
    expect(await discoverWith([])).toEqual([]);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reports a routed action the controller inherits from a project base, under the subclass", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-ruby-inherit-"));
    const baseDir = path.join(tmpDir, "settings");
    fs.mkdirSync(baseDir, { recursive: true });
    const baseFile = path.join(baseDir, "base_controller.rb");
    fs.writeFileSync(
      baseFile,
      "class Settings::BaseController < ApplicationController\n" +
        "  def show\n" +
        "    render :show\n" +
        "  end\n\n" +
        "  def update\n" +
        "    head :ok\n" +
        "  end\n\n" +
        "  def helper\n" +
        "  end\n\n" +
        "  private\n\n" +
        "  def hidden\n" +
        "  end\nend\n",
    );
    const source =
      "class Settings::ProfilesController < Settings::BaseController\n" +
      "  def update\n" +
      "    head :no_content\n" +
      "  end\n" +
      "end\n";
    const tree = await parseRuby(source);
    const routed = new Set(["show", "update", "hidden"]);
    const units = await discoverUnits(tree.rootNode, {
      packs: [
        railsTestPack({
          root: tmpDir,
          routesFor: (controller, action) =>
            controller === "Settings::ProfilesController" && routed.has(action)
              ? [{ method: "GET", path: `/settings/profile/${action}` }]
              : [],
        }),
      ],
      filePath: "settings/profiles_controller.rb",
      cache: diskCache(),
    });

    expect(
      units.map((u) => [
        u.identity.name,
        u.identity.file,
        u.identity.exportPath,
      ]),
    ).toEqual([
      [
        "update",
        "settings/profiles_controller.rb",
        ["Settings::ProfilesController", "update"],
      ],
      ["show", baseFile, ["Settings::ProfilesController", "show"]],
    ]);
    // The base's own `update` is overridden, `helper` is not routed, and
    // `hidden` is private, so none of them is an action of the subclass.
    const inherited = units[1];
    expect(inherited?.boundaryBinding?.semantics).toMatchObject({
      method: "GET",
      path: "/settings/profile/show",
    });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reports a routed inherited action on an empty controller class with no body", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-ruby-empty-"));
    const baseFile = path.join(tmpDir, "items_controller.rb");
    fs.writeFileSync(
      baseFile,
      "class ItemsController < ApplicationController\n" +
        "  def index\n" +
        "    render json: []\n" +
        "  end\nend\n",
    );
    const source = "class PensController < ItemsController\nend\n";
    const tree = await parseRuby(source);
    const units = await discoverUnits(tree.rootNode, {
      packs: [
        railsTestPack({
          root: tmpDir,
          routesFor: (controller, action) =>
            controller === "PensController" && action === "index"
              ? [{ method: "GET", path: "/pens" }]
              : [],
        }),
      ],
      filePath: "pens_controller.rb",
      cache: diskCache(),
    });

    expect(
      units.map((u) => [
        u.identity.name,
        u.identity.file,
        u.identity.exportPath,
        u.boundaryBinding?.semantics,
      ]),
    ).toEqual([
      [
        "index",
        baseFile,
        ["PensController", "index"],
        expect.objectContaining({ method: "GET", path: "/pens" }),
      ],
    ]);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("discovers a controller nested in a module whose bare superclass is defined at top level", async () => {
    const units = await discoverActions(
      "module Api\n" +
        "  class OrdersController < ApplicationController\n" +
        "    def index\n" +
        "    end\n" +
        "  end\n" +
        "end\n",
    );
    expect(units.map((u) => u.identity.name)).toEqual(["index"]);
    expect(units[0]?.identity.exportPath).toEqual([
      "Api::OrdersController",
      "index",
    ]);
  });

  it("prefers the base the enclosing module defines over the top-level one of the same name", async () => {
    const units = await discoverActions(
      "module Api\n" +
        "  class ApplicationController < SomeOtherBase\n" +
        "  end\n" +
        "  class OrdersController < ApplicationController\n" +
        "    def index\n" +
        "    end\n" +
        "  end\n" +
        "end\n",
    );
    expect(units).toEqual([]);
  });

  it("gives a filter its own unit and records it on the actions it covers", async () => {
    const units = await discoverActions(
      "class OrdersController < ApplicationController\n" +
        "  before_action :require_login\n" +
        "  before_action :load_order, only: [:show]\n" +
        "  def index\n" +
        "  end\n" +
        "  def show\n" +
        "  end\n" +
        "  private\n" +
        "  def require_login\n" +
        "    head :unauthorized\n" +
        "  end\n" +
        "  def load_order\n" +
        "  end\n" +
        "end\n",
      railsTestPack({
        filters: [
          {
            name: "before_action",
            methodFrom: "argument",
            skippedBy: "skip_before_action",
            actionKeywords: { include: "only", exclude: "except" },
          },
        ],
        responseStatusCalls: [{ name: "head", statusArgument: 0 }],
        statusCodeNames: { unauthorized: 401 },
      }),
    );

    const kinds = units.map((u) => `${u.identity.kind}:${u.identity.name}`);
    expect(kinds).toEqual([
      "middleware:require_login",
      "middleware:load_order",
      "handler:index",
      "handler:show",
    ]);
    expect(units[2]?.wrappers?.map((one) => one.name)).toEqual([
      "require_login",
    ]);
    expect(units[3]?.wrappers?.map((one) => one.name)).toEqual([
      "require_login",
      "load_order",
    ]);
  });

  it("writes a filter's reference at the file its method is written in", async () => {
    const units = await discoverActions(
      "class OrdersController < ApplicationController\n" +
        "  before_action :require_login\n" +
        "  def index\n" +
        "  end\n" +
        "  def require_login\n" +
        "  end\n" +
        "end\n",
      railsTestPack({
        filters: [{ name: "before_action", methodFrom: "argument" }],
      }),
    );

    // The method is written in the file being read, which the walk knows
    // only by the absolute path a block records.
    expect(units[0]?.identity.file).toBe("controllers/orders_controller.rb");
    expect(units[1]?.wrappers).toEqual([
      { file: "controllers/orders_controller.rb", name: "require_login" },
    ]);
  });

  it("hands the pattern's default status code over as the library default", async () => {
    const units = await discoverActions(
      "class OrdersController < ApplicationController\n" +
        "  def preview\n" +
        "  end\n" +
        "end\n",
      railsTestPack({ defaultStatusCode: 204 }),
    );
    expect(units[0]?.branches[0]?.statusCodeReading).toEqual({
      reading: { kind: "absent" },
      libraryDefault: 204,
    });
  });

  it("exports each action under [controllerQualifiedName, actionName]", async () => {
    const units = await discoverActions(
      "class OrdersController < ApplicationController\n" +
        "  def index\n" +
        "  end\n" +
        "end\n",
    );
    expect(units[0]?.identity.exportPath).toEqual([
      "OrdersController",
      "index",
    ]);
  });

  it("seeds the reach walk with every discovered action's own method", async () => {
    const tree = await parseRuby(
      "class OrdersController < ApplicationController\n" +
        "  def index\n" +
        "    OrderService.new.list_orders\n" +
        "  end\n" +
        "end\n",
    );
    const seeded: string[] = [];
    await discoverUnits(tree.rootNode, {
      packs: [ROUTED_PACK],
      filePath: "controllers/orders_controller.rb",
      absoluteFile: "/app/controllers/orders_controller.rb",
      cache: inMemoryCache(),
      onReachSeed: (raw) => seeded.push(raw.identity.name),
    });
    expect(seeded).toEqual(["index"]);
  });

  it("never calls routingGaps and never builds a gap unit itself; that is project.ts's job", async () => {
    let calls = 0;
    const pattern: ControllerActions = controllerActionsPattern({
      routingGaps: () => {
        calls += 1;
        return ["config/routes.rb also declares mount"];
      },
    });
    const pack: RubyPack = {
      name: "rails",
      protocol: "http",
      discovery: [pattern],
    };

    const units = await discoverActions(
      "class OrdersController < ApplicationController\n" +
        "  def index\n" +
        "  end\n" +
        "end\n",
      pack,
    );
    expect(calls).toBe(0);
    expect(units.every((u) => (u.readings ?? []).length === 0)).toBe(true);
  });

  it("does not discover a method the body marks private with a bare private keyword", async () => {
    const units = await discoverActions(
      "class OrdersController < ApplicationController\n" +
        "  def index\n" +
        "  end\n" +
        "\n" +
        "  private\n" +
        "\n" +
        "  def order_params\n" +
        "  end\n" +
        "end\n",
    );
    expect(units.map((u) => u.identity.name)).toEqual(["index"]);
  });

  it("does not discover a method wrapped as private def name ... end", async () => {
    const units = await discoverActions(
      "class OrdersController < ApplicationController\n" +
        "  private def order_params\n" +
        "  end\n" +
        "\n" +
        "  def index\n" +
        "  end\n" +
        "end\n",
    );
    expect(units.map((u) => u.identity.name)).toEqual(["index"]);
  });

  it("does not discover a method marked private through private :name", async () => {
    const units = await discoverActions(
      "class OrdersController < ApplicationController\n" +
        "  def index\n" +
        "  end\n" +
        "\n" +
        "  def order_params\n" +
        "  end\n" +
        "\n" +
        "  private :order_params\n" +
        "end\n",
    );
    expect(units.map((u) => u.identity.name)).toEqual(["index"]);
  });

  it("does not discover a protected method either", async () => {
    const units = await discoverActions(
      "class OrdersController < ApplicationController\n" +
        "  def index\n" +
        "  end\n" +
        "\n" +
        "  protected\n" +
        "\n" +
        "  def order_params\n" +
        "  end\n" +
        "end\n",
    );
    expect(units.map((u) => u.identity.name)).toEqual(["index"]);
  });

  it("keeps the calls in one respond_to arm off the other arms, in an action and in a filter", async () => {
    const pack = railsTestPack({
      routesFor: () => [],
      filters: [
        {
          name: "before_action",
          methodFrom: "argument",
          actionKeywords: { include: "only", exclude: "except" },
        },
      ],
      responseStatusCalls: [
        { name: "render", statusKeyword: "status" },
        { name: "head", statusArgument: 0, statusKeyword: "status" },
        {
          name: "redirect_to",
          statusKeyword: "status",
          defaultStatusCode: 302,
        },
      ],
      statusCodeNames: {
        ok: 200,
        unauthorized: 401,
        not_acceptable: 406,
      },
      formatSwitch: { name: "respond_to", matchesEvery: ["any", "all"] },
    });
    const units = await discoverActions(
      [
        "class OrdersController < ApplicationController",
        "  before_action :require_sign_in",
        "",
        "  def show",
        "    respond_to do |format|",
        "      format.html { track_page_view }",
        "      format.json { render json: @order, status: :ok }",
        "    end",
        "  end",
        "",
        "  private",
        "",
        "  def require_sign_in",
        "    unless signed_in?",
        "      respond_to do |format|",
        "        format.html do",
        "          clear_session",
        "          redirect_to sign_in_path",
        "        end",
        "        format.json { head :unauthorized }",
        "        format.any { head :not_acceptable }",
        "      end",
        "    end",
        "  end",
        "end",
      ].join("\n"),
      pack,
    );

    const calleesOf = (branch: RawBranch | undefined) =>
      (branch?.effects ?? []).flatMap((e) =>
        e.type === "invocation" ? [e.callee] : [],
      );
    const show = units.find((u) => u.identity.name === "show");
    const jsonBranch = show?.branches.find(
      (b) => b.statusCodeReading?.reading.kind === "written",
    );
    const htmlBranch = show?.branches.find(
      (b) => b.statusCodeReading?.reading.kind === "absent",
    );
    expect(calleesOf(jsonBranch)).not.toContain("track_page_view");
    expect(calleesOf(htmlBranch)).toContain("track_page_view");

    const filter = units.find((u) => u.identity.name === "require_sign_in");
    expect(
      (filter?.branches ?? []).map((b) =>
        b.statusCodeReading?.reading.kind === "written"
          ? b.statusCodeReading.reading.value
          : "handOn",
      ),
    ).toEqual([302, 401, 406, "handOn"]);
    const unauthorized = filter?.branches.find(
      (b) =>
        b.statusCodeReading?.reading.kind === "written" &&
        b.statusCodeReading.reading.value === 401,
    );
    expect(calleesOf(unauthorized)).not.toContain("clear_session");
  });

  it("keeps a call a rescued raise jumped over off the rescue's path, past two tests and out of a block", async () => {
    const pack = railsTestPack({
      routesFor: () => [],
      responseStatusCalls: [{ name: "render", statusKeyword: "status" }],
      statusCodeNames: { ok: 200, bad_request: 400 },
    });
    const units = await discoverActions(
      [
        "class OrdersController < ApplicationController",
        "  def create",
        "    begin",
        "      if params[:a]",
        '        raise ArgumentError, "bad" if params[:b]',
        "      end",
        "      params[:items].each do |item|",
        '        raise ArgumentError, "empty" if item[:empty]',
        "      end",
        "      Order.create!(name: params[:name])",
        "    rescue ArgumentError",
        "      render json: {}, status: :bad_request",
        "      return",
        "    end",
        "    render json: {}, status: :ok",
        "  end",
        "end",
      ].join("\n"),
      pack,
    );

    const create = units.find((u) => u.identity.name === "create");
    const responses = (create?.branches ?? []).flatMap((branch) => {
      const reading = branch.statusCodeReading?.reading;
      if (reading?.kind !== "written") {
        return [];
      }
      const tests = branch.conditions.map(
        (c) => `${c.polarity === "negative" ? "!" : ""}${c.sourceText}`,
      );
      const creates = branch.effects.some(
        (e) => e.type === "invocation" && e.callee === "Order.create!",
      );
      return [`${reading.value} [${tests.join(", ")}] creates: ${creates}`];
    });
    expect(responses).toEqual([
      "400 [catch] creates: true",
      "400 [params[:a], params[:b]] creates: false",
      "400 [params[:a], !params[:b], some iteration of: params[:items].each, item[:empty]] creates: false",
      "400 [!params[:a], some iteration of: params[:items].each, item[:empty]] creates: false",
      "200 [params[:a], !params[:b], !loop exited via throw: params[:items].each] creates: true",
      "200 [!params[:a], !loop exited via throw: params[:items].each] creates: true",
    ]);
  });

  it("stamps routeOrder from declaredRoutes when routesInOrder is true and skips narrowed routes", async () => {
    const basePack = railsTestPack({
      routesFor: (_controller, action) => {
        if (action === "show") {
          return [{ method: "GET", path: "/items/{id}" }];
        }
        if (action === "special") {
          return [{ method: "GET", path: "/items/special" }];
        }
        if (action === "constrained") {
          return [{ method: "GET", path: "/{sitemap}" }];
        }
        return [];
      },
      declaredRoutes: () => [
        {
          method: "GET",
          path: "/{sitemap}",
          to: "items#constrained",
          narrowed: true,
        },
        { method: "GET", path: "/items/{id}", to: "items#show" },
        { method: "GET", path: "/items/special", to: "items#special" },
        { method: "GET", path: "/items/special", to: "items#special_dup" },
      ],
    });
    const orderedPack = { ...basePack, routesInOrder: true };
    const source = [
      "class ItemsController < ApplicationController",
      "  def constrained; end",
      "  def show; end",
      "  def special; end",
      "  def unrouted; end",
      "end",
    ].join("\n");

    const units = await discoverActions(source, orderedPack);
    const byName = new Map(units.map((u) => [u.identity.name, u.routeOrder]));
    expect(byName.get("constrained")).toBeUndefined();
    expect(byName.get("show")).toEqual({ router: orderedPack.name, at: 1 });
    expect(byName.get("special")).toEqual({ router: orderedPack.name, at: 2 });
    expect(byName.get("unrouted")).toBeUndefined();

    const unorderedUnits = await discoverActions(source, basePack);
    expect(unorderedUnits.every((u) => u.routeOrder === undefined)).toBe(true);
  });
});
