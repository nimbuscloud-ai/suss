import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readWrapperMetadata } from "@suss/behavioral-ir";
import { Database } from "@suss/datalog";
import { addPackWords } from "@suss/resolution";

import {
  graphqlFields,
  graphqlObjectFieldsPattern,
  graphqlRubyTestPack,
} from "./__fixtures__/graphqlRubyPattern.js";
import {
  httpClientTestPack,
  wrappedUrls,
} from "./__fixtures__/httpClientRequests.js";
import { railsTestPack } from "./__fixtures__/railsControllerPattern.js";
import { writtenValueOf } from "./facts/resolve.js";
import { parseRuby } from "./parser.js";
import {
  extractRubyProject,
  factsForFile,
  findRubyFiles,
  packWordsOf,
} from "./project.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { ExtractionReport, TimingReport } from "@suss/extractor";
import type { RubyPack } from "./pack.js";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-ruby-project-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function write(relPath: string, content: string): string {
  const full = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

function graphqlRubyPack(root: string): RubyPack {
  return graphqlRubyTestPack({ root });
}

describe("findRubyFiles", () => {
  it("finds every .rb file under a root, skipping non-source directories", () => {
    write("app/graphql/types/campaign_type.rb", "");
    write("vendor/bundle/gems/some_gem.rb", "");
    write("app/graphql/types/README.md", "");
    const found = findRubyFiles(tmpDir).map((f) => path.relative(tmpDir, f));
    expect(found).toEqual(["app/graphql/types/campaign_type.rb"]);
  });
});

describe("extractRubyProject", () => {
  it("extracts summaries across files, resolving a one-hop reference to a file the caller never listed", async () => {
    const graphqlRoot = path.join(tmpDir, "app", "graphql");
    const campaignType = write(
      "app/graphql/types/campaign_type.rb",
      "class Types::CampaignType < Types::BaseObject\n  field :id, ID, null: false\nend\n",
    );
    const queryType = write(
      "app/graphql/types/query_type.rb",
      "class Types::QueryType < Types::BaseObject\n  field :campaign, resolver: Queries::CampaignQuery\nend\n",
    );
    write(
      "app/graphql/queries/campaign_query.rb",
      "class Queries::CampaignQuery < Queries::BaseQuery\n  type Types::CampaignType, null: true\nend\n",
    );

    const { summaries } = await extractRubyProject({
      files: [campaignType, queryType],
      packs: [graphqlRubyPack(graphqlRoot)],
      workspaceRoot: tmpDir,
    });

    expect(summaries.map((s) => s.identity.name).sort()).toEqual(
      ["Campaign.id", "Query.campaign"].sort(),
    );
    expect(summaries.every((s) => s.confidence.level === "high")).toBe(true);

    const queryCampaign = summaries.find(
      (s) => s.identity.name === "Query.campaign",
    );
    expect(queryCampaign?.metadata?.graphql).toMatchObject({
      declaredContract: { returnType: { type: "ref", name: "Campaign" } },
    });

    expect(summaries.map((s) => s.location.file).sort()).toEqual(
      [
        "app/graphql/types/campaign_type.rb",
        "app/graphql/types/query_type.rb",
      ].sort(),
    );
  });

  it("produces no units for a file whose classes match no configured base class", async () => {
    const file = write(
      "app/graphql/my_app_schema.rb",
      "class MyAppSchema < GraphQL::Schema\n  query Types::QueryType\nend\n",
    );
    const { summaries } = await extractRubyProject({
      files: [file],
      packs: [graphqlRubyPack(path.join(tmpDir, "app", "graphql"))],
    });
    expect(summaries).toEqual([]);
  });

  it("keeps location.file absolute when no workspaceRoot is given", async () => {
    const file = write(
      "app/graphql/types/campaign_type.rb",
      "class Types::CampaignType < Types::BaseObject\n  field :id, ID, null: false\nend\n",
    );
    const { summaries } = await extractRubyProject({
      files: [file],
      packs: [graphqlRubyPack(path.join(tmpDir, "app", "graphql"))],
    });
    expect(summaries[0]?.location.file).toBe(file);
  });
});

/** The method and path of every REST boundary in a run, sorted. */
function routesIn(summaries: BehavioralSummary[]): string[] {
  return summaries
    .flatMap((summary) => {
      const semantics = summary.identity.boundaryBinding?.semantics;
      return semantics?.name === "rest"
        ? [`${semantics.method} ${semantics.path}`]
        : [];
    })
    .sort();
}

describe("a client method whose class is constructed more than once", () => {
  it("is a client of one route per construction", async () => {
    const client = write(
      "app/clients/api.rb",
      [
        "class Api",
        "  def initialize(base)",
        "    @base = base",
        "  end",
        "",
        "  def items",
        "    HttpClient.get(@base)",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const wiring = write(
      "config/wiring.rb",
      ['USERS = Api.new("/users")', 'ORDERS = Api.new("/orders")', ""].join(
        "\n",
      ),
    );

    const { summaries } = await extractRubyProject({
      files: [client, wiring],
      packs: [httpClientTestPack()],
      workspaceRoot: tmpDir,
    });

    expect(routesIn(summaries)).toEqual(["GET /orders", "GET /users"]);
    const clients = summaries.filter(
      (s) => s.identity.boundaryBinding?.semantics.name === "rest",
    );
    expect(new Set(clients.map((s) => s.identity.id)).size).toBe(2);
  });

  it("takes the request method from the request object each construction was handed", async () => {
    const client = write(
      "app/clients/api.rb",
      [
        "class Api",
        "  def initialize(request)",
        "    @request = request",
        "  end",
        "",
        "  def send_it",
        "    conn = HttpClient.build",
        "    conn.send_it(@request)",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const wiring = write(
      "config/wiring.rb",
      [
        'USERS = Api.new(HttpClient::Get.new(URI("/users")))',
        'ORDERS = Api.new(HttpClient::Post.new(URI("/orders")))',
        "",
      ].join("\n"),
    );

    const { summaries } = await extractRubyProject({
      files: [client, wiring],
      packs: [httpClientTestPack(wrappedUrls())],
      workspaceRoot: tmpDir,
    });

    expect(routesIn(summaries)).toEqual(["GET /users", "POST /orders"]);
  });

  it("reads the field each construction filled into the URL the call interpolates", async () => {
    const client = write(
      "app/clients/api.rb",
      [
        "class Api",
        "  def initialize(base)",
        "    @base = base",
        "  end",
        "",
        "  def items",
        '    HttpClient.get("#{@base}/items")',
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const wiring = write(
      "config/wiring.rb",
      ['USERS = Api.new("/users")', 'ORDERS = Api.new("/orders")', ""].join(
        "\n",
      ),
    );

    const { summaries } = await extractRubyProject({
      files: [client, wiring],
      packs: [httpClientTestPack()],
      workspaceRoot: tmpDir,
    });

    expect(routesIn(summaries)).toEqual([
      "GET /orders/items",
      "GET /users/items",
    ]);
  });
});

describe("environment reads on a summary", () => {
  const configReads = (summary: BehavioralSummary | undefined) =>
    summary?.transitions.flatMap((t) =>
      t.effects.flatMap((effect) =>
        effect.type === "interaction" &&
        effect.interaction.class === "config-read"
          ? [effect.interaction]
          : [],
      ),
    );

  it("puts a resolver body's reads on the field and a file's load-time reads on a module-init unit", async () => {
    const campaignType = write(
      "app/graphql/types/campaign_type.rb",
      [
        'PAGE_SIZE = ENV.fetch("PAGE_SIZE", "20")',
        "",
        "class Types::CampaignType < Types::BaseObject",
        "  field :banner, String, null: false",
        "",
        "  def banner",
        '    ENV["BANNER_BUCKET"]',
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const { summaries } = await extractRubyProject({
      files: [campaignType],
      packs: [graphqlRubyPack(path.join(tmpDir, "app", "graphql"))],
      workspaceRoot: tmpDir,
    });

    const field = summaries.find((s) => s.identity.name === "Campaign.banner");
    expect(configReads(field)).toEqual([
      { class: "config-read", name: "BANNER_BUCKET", defaulted: false },
    ]);

    const moduleInit = summaries.find((s) => s.kind === "module-init");
    expect(moduleInit?.identity.name).toBe("campaign_type.rb");
    expect(moduleInit?.location.file).toBe(
      "app/graphql/types/campaign_type.rb",
    );
    expect(configReads(moduleInit)).toEqual([
      {
        class: "config-read",
        name: "PAGE_SIZE",
        defaulted: true,
        default: "20",
      },
    ]);
  });

  it("reports a name handed to a settings helper in the unit that calls it", async () => {
    const settings = write(
      "app/graphql/settings.rb",
      [
        "module Settings",
        "  def self.setting(key)",
        "    ENV.fetch(key)",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const campaignType = write(
      "app/graphql/types/campaign_type.rb",
      [
        'BUCKET = Settings.setting("BANNER_BUCKET")',
        "",
        "class Types::CampaignType < Types::BaseObject",
        "  field :region, String, null: false",
        "",
        "  def region",
        '    Settings.setting("AWS_REGION")',
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const { summaries } = await extractRubyProject({
      files: [settings, campaignType],
      packs: [graphqlRubyPack(path.join(tmpDir, "app", "graphql"))],
      workspaceRoot: tmpDir,
    });

    const field = summaries.find((s) => s.identity.name === "Campaign.region");
    expect(configReads(field)).toEqual([
      { class: "config-read", name: "AWS_REGION", defaulted: false },
    ]);

    const moduleInit = summaries.find(
      (s) =>
        s.kind === "module-init" &&
        s.location.file === "app/graphql/types/campaign_type.rb",
    );
    expect(configReads(moduleInit)).toEqual([
      { class: "config-read", name: "BANNER_BUCKET", defaulted: false },
    ]);
  });

  it("reports a helper's read and a default a call runs in a method the field reaches", async () => {
    const settings = write(
      "app/graphql/settings.rb",
      [
        "module Settings",
        "  def self.setting(key)",
        "    ENV.fetch(key)",
        "  end",
        "end",
        "",
        "class Ledger",
        '  def initialize(table: ENV.fetch("LEDGER_TABLE", "ledger"))',
        "    @table = table",
        "  end",
        "end",
        "",
        "module Regions",
        "  def self.current",
        '    Settings.setting("AWS_REGION")',
        "  end",
        "",
        "  def self.ledger",
        "    Ledger.new",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const campaignType = write(
      "app/graphql/types/campaign_type.rb",
      [
        "class Types::CampaignType < Types::BaseObject",
        "  field :region, String, null: false",
        "",
        "  def region",
        "    Regions.ledger",
        "    Regions.current",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const { summaries } = await extractRubyProject({
      files: [settings, campaignType],
      packs: [graphqlRubyPack(path.join(tmpDir, "app", "graphql"))],
      workspaceRoot: tmpDir,
    });

    const reached = (name: string) =>
      configReads(summaries.find((s) => s.identity.name === name));
    expect([reached("current"), reached("ledger")]).toEqual([
      [{ class: "config-read", name: "AWS_REGION", defaulted: false }],
      [
        {
          class: "config-read",
          name: "LEDGER_TABLE",
          defaulted: true,
          default: "ledger",
        },
      ],
    ]);
  });

  it("puts a boot template's reads on a load-time unit for the template, through a helper too", async () => {
    const settings = write(
      "config/settings.rb",
      [
        "module Settings",
        "  def self.setting(key)",
        "    ENV.fetch(key)",
        "  end",
        "",
        "  def self.cache_url",
        '    ENV["CACHE_URL"]',
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const template = write(
      "config/cable.yml",
      [
        "production:",
        '  url: <%= ENV.fetch("REDIS_URL") { "redis://localhost:6379/1" } %>',
        '  region: <%= Settings.setting("AWS_REGION") %>',
        "  cache: <%= Settings.cache_url %>",
        "",
      ].join("\n"),
    );
    const pack: RubyPack = {
      ...graphqlRubyPack(path.join(tmpDir, "app", "graphql")),
      bootTemplates: () => [template],
    };
    const { summaries } = await extractRubyProject({
      files: [settings],
      packs: [pack],
      workspaceRoot: tmpDir,
    });

    const moduleInit = summaries.find(
      (s) => s.location.file === "config/cable.yml",
    );
    expect(moduleInit?.kind).toBe("module-init");
    expect(moduleInit?.identity.name).toBe("cable.yml");
    expect(configReads(moduleInit)).toEqual([
      { class: "config-read", name: "REDIS_URL", defaulted: true },
      { class: "config-read", name: "AWS_REGION", defaulted: false },
    ]);
    const cacheUrl = summaries.find((s) => s.identity.name === "cache_url");
    expect(configReads(cacheUrl)).toEqual([
      { class: "config-read", name: "CACHE_URL", defaulted: false },
    ]);
  });
});

describe("the unit for what a file does when it loads", () => {
  /** A job script and the method it calls, with no discovery pattern to find either. */
  async function extractJob(entry: string[]): Promise<BehavioralSummary[]> {
    write(
      "app/sync.rb",
      ["def run_report", '  ENV["REPORT_BUCKET"]', "end", ""].join("\n"),
    );
    write("bin/run_sync.rb", `${entry.join("\n")}\n`);
    const { summaries } = await extractRubyProject({
      files: findRubyFiles(tmpDir),
      packs: [graphqlRubyPack(path.join(tmpDir, "app", "graphql"))],
      workspaceRoot: tmpDir,
    });
    return summaries;
  }

  it("names the unit after the file and leaves it with no boundary", async () => {
    const summaries = await extractJob(["run_report"]);
    const init = summaries.find((s) => s.location.file === "bin/run_sync.rb");
    expect(init?.kind).toBe("module-init");
    expect(init?.identity.name).toBe("run_sync.rb");
    expect(init?.identity.boundaryBinding).toBeNull();
  });

  it("reports a file whose module scope reads the environment and calls nothing", async () => {
    const summaries = await extractJob(['BUCKET = ENV["BUCKET"]']);
    const init = summaries.find((s) => s.location.file === "bin/run_sync.rb");
    expect(init?.kind).toBe("module-init");
    expect(summaries.some((s) => s.identity.name === "run_report")).toBe(false);
  });

  it("reports nothing for a file whose module scope neither reads nor calls anything", async () => {
    const summaries = await extractJob(["PAGE_SIZE = 20"]);
    expect(summaries.some((s) => s.location.file === "bin/run_sync.rb")).toBe(
      false,
    );
  });
});

describe("module imports on a summary", () => {
  it("records the files a require_relative resolves to and the files whose constants the file reads", async () => {
    const settings = write(
      "app/graphql/settings.rb",
      'module Settings\n  REGION = ENV.fetch("REGION", "us-east-1")\nend\n',
    );
    const helpers = write(
      "app/graphql/types/helpers.rb",
      "module Helpers\nend\n",
    );
    const campaignType = write(
      "app/graphql/types/campaign_type.rb",
      [
        'require_relative "helpers"',
        "",
        "class Types::CampaignType < Types::BaseObject",
        "  field :region, String, null: false",
        "",
        "  def region",
        "    Settings::REGION",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const { summaries } = await extractRubyProject({
      files: [settings, helpers, campaignType],
      packs: [graphqlRubyPack(path.join(tmpDir, "app", "graphql"))],
      workspaceRoot: tmpDir,
    });

    const field = summaries.find((s) => s.identity.name === "Campaign.region");
    expect(field?.metadata?.moduleImports).toEqual([
      "app/graphql/settings.rb",
      "app/graphql/types/helpers.rb",
    ]);
    const settingsInit = summaries.find(
      (s) => s.location.file === "app/graphql/settings.rb",
    );
    expect(settingsInit?.kind).toBe("module-init");
    expect(settingsInit?.metadata?.moduleImports).toEqual([]);
  });
});

/** The generated base classes a graphql-ruby project extends, so an ancestor walk over these fixtures ends where a generated project's does. */
function writeBaseClasses(): void {
  write(
    "app/graphql/types/base_object.rb",
    "class Types::BaseObject < GraphQL::Schema::Object\nend\n",
  );
  write(
    "app/graphql/queries/base_query.rb",
    "class Queries::BaseQuery < GraphQL::Schema::Resolver\nend\n",
  );
  write(
    "app/graphql/mutations/base_mutation.rb",
    "class Mutations::BaseMutation < GraphQL::Schema::Mutation\nend\n",
  );
}

/** Every sentence one field's summary leaves behind, so a test sees the ones it did not ask for. */
async function gapsOfOnlyField(file: string): Promise<string[]> {
  const { summaries } = await extractRubyProject({
    files: [file],
    packs: [graphqlRubyPack(path.join(tmpDir, "app", "graphql"))],
  });
  expect(summaries).toHaveLength(1);
  return (summaries[0]?.gaps ?? []).map((gap) => gap.description);
}

/** What one field's summary says it resolves to on each path, which is nothing when no method was found behind it. */
async function outputsOfOnlyField(file: string): Promise<unknown[]> {
  const { summaries } = await extractRubyProject({
    files: [file],
    packs: [graphqlRubyPack(path.join(tmpDir, "app", "graphql"))],
  });
  expect(summaries).toHaveLength(1);
  return (summaries[0]?.transitions ?? []).map((t) => t.output);
}

/** A `String, null: false` field read from `object.name`, which the code leaves unread and the declared type fills in. */
const DECLARED_TEXT = [{ type: "return", value: { type: "text" } }];

describe("the method behind a field", () => {
  beforeEach(writeBaseClasses);

  it("finds the method a concern the class includes defines", async () => {
    write(
      "app/graphql/concerns/displayable.rb",
      "module Concerns::Displayable\n  def display_name\n    object.name\n  end\nend\n",
    );
    const organizerType = write(
      "app/graphql/types/organizer_type.rb",
      "class Types::OrganizerType < Types::BaseObject\n  include Concerns::Displayable\n\n  field :display_name, String, null: false\nend\n",
    );
    expect(await outputsOfOnlyField(organizerType)).toEqual(DECLARED_TEXT);
  });

  it("finds the method a superclass defines", async () => {
    write(
      "app/graphql/types/base_person_type.rb",
      "class Types::BasePersonType < Types::BaseObject\n  def display_name\n    object.name\n  end\nend\n",
    );
    const organizerType = write(
      "app/graphql/types/organizer_type.rb",
      "class Types::OrganizerType < Types::BasePersonType\n  field :display_name, String, null: false\nend\n",
    );
    const { summaries } = await extractRubyProject({
      files: [organizerType],
      packs: [
        graphqlRubyTestPack({
          root: path.join(tmpDir, "app", "graphql"),
          fields: graphqlFields(["Types::BaseObject", "Types::BasePersonType"]),
        }),
      ],
    });
    expect(summaries[0]?.transitions.map((t) => t.output)).toEqual(
      DECLARED_TEXT,
    );
  });

  it("finds the resolve method a wired class inherits, and says nothing about a call on a name nothing declares", async () => {
    write(
      "app/graphql/queries/base_query.rb",
      "class Queries::BaseQuery < GraphQL::Schema::Resolver\n  def resolve(**args)\n    scope.find_by(args)\n  end\nend\n",
    );
    write(
      "app/graphql/queries/campaign_query.rb",
      "class Queries::CampaignQuery < Queries::BaseQuery\n  type Types::CampaignType, null: true\nend\n",
    );
    const queryType = write(
      "app/graphql/types/query_type.rb",
      "class Types::QueryType < Types::BaseObject\n  field :campaign, resolver: Queries::CampaignQuery\nend\n",
    );
    expect(await gapsOfOnlyField(queryType)).toEqual([]);
  });

  it("reads the arguments a wired class inherits from its base class", async () => {
    write(
      "app/graphql/queries/base_query.rb",
      "class Queries::BaseQuery < GraphQL::Schema::Resolver\n  argument :account_id, ID, required: true\n\n  def resolve(account_id:)\n    account_id\n  end\nend\n",
    );
    write(
      "app/graphql/queries/campaign_query.rb",
      "class Queries::CampaignQuery < Queries::BaseQuery\n  type Types::CampaignType, null: true\nend\n",
    );
    const queryType = write(
      "app/graphql/types/query_type.rb",
      "class Types::QueryType < Types::BaseObject\n  field :campaign, resolver: Queries::CampaignQuery\nend\n",
    );
    const { summaries } = await extractRubyProject({
      files: [queryType],
      packs: [graphqlRubyPack(path.join(tmpDir, "app", "graphql"))],
    });
    expect(summaries[0]?.metadata?.graphql).toMatchObject({
      declaredContract: {
        args: [{ name: "accountId", type: { type: "text" }, required: true }],
      },
    });
  });

  it("takes the concern Ruby takes when two concerns share a base that also defines the method", async () => {
    write(
      "app/graphql/concerns/base_greeter.rb",
      "module Concerns::BaseGreeter\n  def display_name\n  end\nend\n",
    );
    write(
      "app/graphql/concerns/greeter_a.rb",
      "module Concerns::GreeterA\n  include Concerns::BaseGreeter\n\n  def display_name\n    object.name\n  end\nend\n",
    );
    write(
      "app/graphql/concerns/greeter_b.rb",
      "module Concerns::GreeterB\n  include Concerns::BaseGreeter\nend\n",
    );
    const organizerType = write(
      "app/graphql/types/organizer_type.rb",
      "class Types::OrganizerType < Types::BaseObject\n  include Concerns::GreeterA\n  include Concerns::GreeterB\n\n  field :display_name, String, null: false\nend\n",
    );
    // Ruby calls GreeterA's, which reads the name. BaseGreeter's has
    // nothing in it, so reading that one would resolve the field to null.
    expect(await outputsOfOnlyField(organizerType)).toEqual(DECLARED_TEXT);
  });

  it("mixes a module in once when two includes name it", async () => {
    write(
      "app/graphql/concerns/greeter.rb",
      "module Concerns::Greeter\n  def display_name\n    object.name\n  end\nend\n",
    );
    const organizerType = write(
      "app/graphql/types/organizer_type.rb",
      "class Types::OrganizerType < Types::BaseObject\n  include Concerns::Greeter\n  include Concerns::Greeter\n\n  field :display_name, String, null: false\nend\n",
    );
    expect(await outputsOfOnlyField(organizerType)).toEqual(DECLARED_TEXT);
  });

  it("names a mixin written as something other than a constant path", async () => {
    const organizerType = write(
      "app/graphql/types/organizer_type.rb",
      "class Types::OrganizerType < Types::BaseObject\n  include concern_for(:display)\n\n  field :display_name, String, null: false\nend\n",
    );
    expect(await gapsOfOnlyField(organizerType)).toEqual([
      "This field could be answered by a method inherited from concern_for(:display), which this run did not read, so whether one exists was not settled here",
    ]);
  });

  it("will not answer with a method further along than an ancestor it could not read", async () => {
    write(
      "app/graphql/concerns/known.rb",
      "module Concerns::Known\n  def display_name\n    object.name\n  end\nend\n",
    );
    const organizerType = write(
      "app/graphql/types/organizer_type.rb",
      "class Types::OrganizerType < Types::BaseObject\n  include Concerns::Known\n  include Concerns::Missing\n\n  field :display_name, String, null: false\nend\n",
    );
    expect(await gapsOfOnlyField(organizerType)).toEqual([
      "This field could be answered by a method inherited from Concerns::Missing, which this run did not read, so whether one exists was not settled here",
    ]);
  });

  it("will not say a field has no method while a concern it could not read might define one", async () => {
    const organizerType = write(
      "app/graphql/types/organizer_type.rb",
      "class Types::OrganizerType < Types::BaseObject\n  include Concerns::Displayable\n\n  field :display_name, String, null: false\nend\n",
    );
    expect(await gapsOfOnlyField(organizerType)).toEqual([
      "This field could be answered by a method inherited from Concerns::Displayable, which this run did not read, so whether one exists was not settled here",
    ]);
  });

  it("follows a field answered by define_method with an inline block", async () => {
    const organizerType = write(
      "app/graphql/types/organizer_type.rb",
      "class Types::OrganizerType < Types::BaseObject\n  define_method(:display_name) { object.name }\n\n  field :display_name, String, null: false\nend\n",
    );
    expect(await gapsOfOnlyField(organizerType)).toEqual([]);
  });

  it("will not say a field has no method while define_method without a readable body might have defined one", async () => {
    const organizerType = write(
      "app/graphql/types/organizer_type.rb",
      "class Types::OrganizerType < Types::BaseObject\n  define_method(:display_name, name_reader)\n\n  field :display_name, String, null: false\nend\n",
    );
    expect(await gapsOfOnlyField(organizerType)).toEqual([
      "This field could be answered by a method defined with define_method without a readable body, so whether one exists was not settled here",
    ]);
  });

  it("says a field whose whole ancestry it read has no method behind it", async () => {
    const campaignType = write(
      "app/graphql/types/campaign_type.rb",
      "class Types::CampaignType < Types::BaseObject\n  field :id, ID, null: false\nend\n",
    );
    expect(await gapsOfOnlyField(campaignType)).toEqual([
      "This unit is a declaration without a body behind it, so what it does wasn't read here",
    ]);
  });

  it("says nothing at all about a method it read that has nothing in it", async () => {
    const organizerType = write(
      "app/graphql/types/organizer_type.rb",
      "class Types::OrganizerType < Types::BaseObject\n  field :status, String, null: true\n\n  def status\n  end\nend\n",
    );
    expect(await gapsOfOnlyField(organizerType)).toEqual([]);
  });

  it("names the wired class it could not reach, and says nothing else", async () => {
    const queryType = write(
      "app/graphql/types/query_type.rb",
      "class Types::QueryType < Types::BaseObject\n  field :campaign, resolver: Queries::CampaignQuery\nend\n",
    );
    expect(await gapsOfOnlyField(queryType)).toEqual([
      "This field is wired to Queries::CampaignQuery, which this run did not read, so what it does wasn't read here",
    ]);
  });

  it("says a wired class whose whole ancestry it read defines no resolver method", async () => {
    write(
      "app/graphql/queries/campaign_query.rb",
      "class Queries::CampaignQuery < Queries::BaseQuery\n  type Types::CampaignType, null: true\nend\n",
    );
    const queryType = write(
      "app/graphql/types/query_type.rb",
      "class Types::QueryType < Types::BaseObject\n  field :campaign, resolver: Queries::CampaignQuery\nend\n",
    );
    expect(await gapsOfOnlyField(queryType)).toEqual([
      "This field is wired to Queries::CampaignQuery, which defines no resolve method anywhere in its ancestry, so what it does wasn't read here",
    ]);
  });

  it("names a wiring value it cannot follow, and says nothing else", async () => {
    const queryType = write(
      "app/graphql/types/query_type.rb",
      "class Types::QueryType < Types::BaseObject\n  field :campaign, resolver: resolver_for(:campaign)\nend\n",
    );
    expect(await gapsOfOnlyField(queryType)).toEqual([
      "This field is wired to resolver_for(:campaign), which is not a constant path this reader follows, so what it does wasn't read here",
    ]);
  });

  it("puts the database work a resolver method does on the field's transitions", async () => {
    const graphqlRoot = path.join(tmpDir, "app", "graphql");
    const orderType = write(
      "app/graphql/types/order_type.rb",
      [
        "class Types::OrderType < Types::BaseObject",
        "  field :total, Integer, null: false",
        "",
        "  def total",
        "    Order.where(id: 1).first",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    write(
      "app/models/order.rb",
      ["class Order < ApplicationRecord", "end", ""].join("\n"),
    );
    const models = write(
      "app/models/application_record.rb",
      ["class ApplicationRecord < ActiveRecord::Base", "end", ""].join("\n"),
    );

    const pack: RubyPack = {
      ...graphqlRubyPack(graphqlRoot),
      storage: [
        {
          baseClasses: ["ActiveRecord::Base"],
          writes: ["update", "destroy", "save"],
          reads: ["find", "where", "first"],
          givesBack: ["find", "where", "first"],
          storageSystem: "postgresql",
        },
      ],
    };
    const { summaries } = await extractRubyProject({
      files: [orderType, path.join(tmpDir, "app/models/order.rb"), models],
      packs: [pack],
    });

    const storage = summaries
      .flatMap((summary) =>
        (summary.transitions ?? []).flatMap((transition) => transition.effects),
      )
      .filter(
        (effect) =>
          effect.type === "interaction" &&
          effect.interaction.class === "storage-access",
      );
    expect(storage).toHaveLength(1);
  });

  it("records the model a resolver reads through the pack's loader, and reports no gap for the call", async () => {
    const graphqlRoot = path.join(tmpDir, "app", "graphql");
    const orderType = write(
      "app/graphql/types/order_type.rb",
      [
        "class Types::OrderType < Types::BaseObject",
        "  field :user, Types::UserType, null: false",
        "",
        "  def user",
        "    dataloader.with(Sources::ActiveRecordBelongsTo, ::User).load(object.user_id)",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const user = write(
      "app/models/user.rb",
      ["class User < ApplicationRecord", "end", ""].join("\n"),
    );
    const models = write(
      "app/models/application_record.rb",
      ["class ApplicationRecord < ActiveRecord::Base", "end", ""].join("\n"),
    );

    const pack: RubyPack = {
      ...graphqlRubyPack(graphqlRoot),
      storage: [
        {
          baseClasses: ["ActiveRecord::Base"],
          writes: ["update", "destroy", "save"],
          reads: ["find", "where", "first"],
          givesBack: ["find", "where", "first"],
          storageSystem: "postgresql",
        },
      ],
      loaders: [
        {
          loader: "dataloader",
          pick: "with",
          reads: ["load", "load_all"],
          shortcuts: ["dataload", "dataload_record"],
        },
      ],
    };
    const { summaries } = await extractRubyProject({
      files: [orderType, user, models],
      packs: [pack],
    });

    const storage = summaries
      .flatMap((summary) =>
        (summary.transitions ?? []).flatMap((transition) => transition.effects),
      )
      .filter(
        (effect) =>
          effect.type === "interaction" &&
          effect.interaction.class === "storage-access",
      );
    expect(storage).toHaveLength(1);
    const semantics =
      storage[0]?.type === "interaction" ? storage[0].binding.semantics : null;
    expect(semantics?.name === "storage" ? semantics.container : null).toBe(
      "User",
    );
    expect(summaries.flatMap((summary) => summary.gaps)).toEqual([]);
  });
});

describe("the class a field is wired to, and the hooks it runs", () => {
  beforeEach(writeBaseClasses);

  const MUTATION_TYPE =
    "class Types::MutationType < Types::BaseObject\n  field :approve, mutation: Mutations::Approve\nend\n";

  /** Extracts every file written so far, with `app/graphql` as the root. */
  async function extractAll(): Promise<BehavioralSummary[]> {
    const { summaries } = await extractRubyProject({
      files: findRubyFiles(tmpDir),
      packs: [graphqlRubyPack(path.join(tmpDir, "app", "graphql"))],
      workspaceRoot: tmpDir,
    });
    return summaries;
  }

  function field(summaries: readonly BehavioralSummary[], name: string) {
    const found = summaries.find((s) => s.identity.name === name);
    expect(found, name).toBeDefined();
    return found as BehavioralSummary;
  }

  /** What the field's own transitions call. The calls its hooks make are left out. */
  function calls(summary: BehavioralSummary): string[] {
    return summary.transitions
      .filter((t) => readWrapperMetadata(t)?.from === undefined)
      .flatMap((t) =>
        t.effects.flatMap((e) => (e.type === "invocation" ? [e.callee] : [])),
      );
  }

  it("reads a wired class from whichever file of the run declares it, outside the root too", async () => {
    write("app/graphql/types/mutation_type.rb", MUTATION_TYPE);
    write(
      "packs/approvals/approve.rb",
      "class Mutations::Approve < Mutations::BaseMutation\n  argument :id, ID, required: true\n  field :ok, Boolean, null: false\n\n  def resolve(id:)\n    Approval.record(id)\n  end\nend\n",
    );
    const approve = field(await extractAll(), "Mutation.approve");
    expect(approve.gaps).toEqual([]);
    expect(calls(approve)).toEqual(["Approval.record"]);
    expect(
      approve.inputs.flatMap((input) =>
        input.type === "parameter" ? [input.name] : [],
      ),
    ).toEqual(["id"]);
  });

  it("follows a wiring value through a constant the project assigns the class to", async () => {
    write(
      "app/graphql/types/mutation_type.rb",
      "APPROVAL = Mutations::Approve\n\nclass Types::MutationType < Types::BaseObject\n  field :approve, mutation: APPROVAL\nend\n",
    );
    write(
      "app/graphql/mutations/approve.rb",
      "class Mutations::Approve < Mutations::BaseMutation\n  def resolve\n    Approval.record(:now)\n  end\nend\n",
    );
    expect(calls(field(await extractAll(), "Mutation.approve"))).toEqual([
      "Approval.record",
    ]);
  });

  it("still finds a wired class outside the run by the path convention", async () => {
    write(
      "app/graphql/mutations/approve.rb",
      "class Mutations::Approve < Mutations::BaseMutation\n  def resolve\n    Approval.record(:now)\n  end\nend\n",
    );
    const mutationType = write(
      "app/graphql/types/mutation_type.rb",
      MUTATION_TYPE,
    );
    const { summaries } = await extractRubyProject({
      files: [mutationType],
      packs: [graphqlRubyPack(path.join(tmpDir, "app", "graphql"))],
    });
    expect(calls(field(summaries, "Mutation.approve"))).toEqual([
      "Approval.record",
    ]);
  });

  it("says whether a hook runs is not settled when the project defines one past a module it could not read", async () => {
    write("app/graphql/types/mutation_type.rb", MUTATION_TYPE);
    write(
      "app/graphql/mutations/approve.rb",
      "class Mutations::Approve < Mutations::Signed\n  include Gem::Tracking\n\n  def resolve\n  end\nend\n",
    );
    write(
      "app/graphql/mutations/signed.rb",
      'class Mutations::Signed < Mutations::BaseMutation\n  def ready?(**args)\n    raise GraphQL::ExecutionError, "Sign in" unless context[:user]\n    true\n  end\nend\n',
    );
    const approve = field(await extractAll(), "Mutation.approve");
    expect(approve.gaps.map((gap) => gap.description)).toEqual([
      "This field's Mutations::Approve could be stopped by a ready? hook inherited from Gem::Tracking, which this run did not read, so whether one runs was not settled here",
    ]);
    expect(readWrapperMetadata(approve)).toBeUndefined();
  });

  it("says nothing about hooks when only a module it could not read might define one", async () => {
    write("app/graphql/types/mutation_type.rb", MUTATION_TYPE);
    write(
      "app/graphql/mutations/approve.rb",
      "class Mutations::Approve < Mutations::BaseMutation\n  include Gem::Tracking\n\n  def resolve\n    Approval.record(:now)\n  end\nend\n",
    );
    const approve = field(await extractAll(), "Mutation.approve");
    expect(approve.gaps).toEqual([]);
    expect(approve.transitions.map((t) => t.output.type)).toEqual(["return"]);
  });

  it("reads a hook's return false, payload as stopping the field, and a bare return too", async () => {
    write("app/graphql/types/mutation_type.rb", MUTATION_TYPE);
    write(
      "app/graphql/mutations/approve.rb",
      [
        "class Mutations::Approve < Mutations::BaseMutation",
        "  def ready?(**args)",
        '    return false, { errors: ["closed"] } if Window.closed?',
        "    return if Window.paused?",
        "    return [true, nil] if Window.open?",
        "    true",
        "  end",
        "",
        "  def resolve",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const summaries = await extractAll();
    const hook = summaries.find((s) => s.identity.name === "ready?");
    expect(hook?.transitions.map((t) => t.output.type)).toEqual([
      "return",
      "return",
      "delegate",
      "delegate",
    ]);
  });

  it("puts what a hook reads only on the paths that reach the read", async () => {
    write("app/graphql/types/mutation_type.rb", MUTATION_TYPE);
    write(
      "app/graphql/mutations/approve.rb",
      [
        "class Mutations::Approve < Mutations::BaseMutation",
        "  def ready?(**args)",
        '    return false, { errors: ["closed"] } if Window.closed?',
        '    ENV.fetch("APPROVALS_OPEN")',
        "  end",
        "",
        "  def resolve",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const hook = (await extractAll()).find((s) => s.identity.name === "ready?");
    expect(
      hook?.transitions.map((t) => [
        t.output.type,
        t.effects.flatMap((e) =>
          e.type === "interaction" && e.interaction.class === "config-read"
            ? [`${e.interaction.name}@${e.location?.start}`]
            : [],
        ),
      ]),
    ).toEqual([
      ["return", []],
      ["delegate", ["APPROVALS_OPEN@4"]],
    ]);
  });

  it("follows super from a class's hook to the one a concern it includes defines", async () => {
    write(
      "app/graphql/types/mutation_type.rb",
      "class Types::MutationType < Types::BaseObject\n  field :approve, mutation: Mutations::Approve\n  field :reject, mutation: Mutations::Reject\nend\n",
    );
    write(
      "app/graphql/concerns/signed_in.rb",
      'module SignedIn\n  def ready?(**args)\n    raise GraphQL::ExecutionError, "Sign in" unless context[:user]\n    super\n  end\nend\n',
    );
    write(
      "app/graphql/mutations/approve.rb",
      'class Mutations::Approve < Mutations::BaseMutation\n  include SignedIn\n\n  def ready?(**args)\n    raise GraphQL::ExecutionError, "Closed" if Window.closed?\n    super\n  end\n\n  def resolve\n    Approval.record(:now)\n  end\nend\n',
    );
    write(
      "app/graphql/mutations/reject.rb",
      "class Mutations::Reject < Mutations::BaseMutation\n  include SignedIn\n\n  def resolve\n    Approval.reject(:now)\n  end\nend\n",
    );
    const summaries = await extractAll();
    const approve = field(summaries, "Mutation.approve");
    expect(
      approve.transitions.map((t) =>
        t.output.type === "throw" ? t.output.message : t.output.type,
      ),
    ).toEqual(["Closed", "Sign in", "return"]);
    // Both fields run the concern's hook, and it gets one summary.
    expect(
      summaries
        .filter((s) => s.kind === "middleware")
        .map((s) => s.location.file)
        .sort(),
    ).toEqual([
      "app/graphql/concerns/signed_in.rb",
      "app/graphql/mutations/approve.rb",
    ]);
  });

  it("reads a hook with nothing in its body as stopping the field, since it returns nil", async () => {
    write("app/graphql/types/mutation_type.rb", MUTATION_TYPE);
    write(
      "app/graphql/mutations/approve.rb",
      "class Mutations::Approve < Mutations::BaseMutation\n  def authorized?(**args)\n  end\n\n  def resolve\n    Approval.record(:now)\n  end\nend\n",
    );
    const approve = field(await extractAll(), "Mutation.approve");
    // The hook's nil resolves the field to null before `resolve` runs.
    expect(approve.transitions.map((t) => t.output)).toEqual([
      { type: "return", value: { type: "null" } },
      { type: "return", value: null },
    ]);
  });

  it("reads no hooks when the pack lists none", async () => {
    write("app/graphql/types/mutation_type.rb", MUTATION_TYPE);
    write(
      "app/graphql/mutations/approve.rb",
      'class Mutations::Approve < Mutations::BaseMutation\n  def ready?(**args)\n    raise GraphQL::ExecutionError, "Closed"\n  end\n\n  def resolve\n    Approval.record(:now)\n  end\nend\n',
    );
    const { resolverHooks: _hooks, ...withoutHooks } =
      graphqlObjectFieldsPattern({ root: path.join(tmpDir, "app", "graphql") });
    const { summaries } = await extractRubyProject({
      files: findRubyFiles(tmpDir),
      packs: [
        {
          name: "graphql-ruby",
          protocol: "http-graphql",
          discovery: [withoutHooks],
        },
      ],
      workspaceRoot: tmpDir,
    });
    expect(summaries.filter((s) => s.kind === "middleware")).toEqual([]);
    expect(
      field(summaries, "Mutation.approve").transitions.map(
        (t) => t.output.type,
      ),
    ).toEqual(["return"]);
  });

  it("reads the method a field's resolver_method keyword gives", async () => {
    const queryType = write(
      "app/graphql/types/query_type.rb",
      "class Types::QueryType < Types::BaseObject\n  field :total, Integer, null: false, resolver_method: :count_all\n\n  def count_all\n    Ledger.total(:all)\n  end\nend\n",
    );
    const { summaries } = await extractRubyProject({
      files: [queryType],
      packs: [graphqlRubyPack(path.join(tmpDir, "app", "graphql"))],
    });
    expect(calls(field(summaries, "Query.total"))).toEqual(["Ledger.total"]);
  });

  it("says a resolver_method nothing defines left the field unread", async () => {
    const queryType = write(
      "app/graphql/types/query_type.rb",
      "class Types::QueryType < Types::BaseObject\n  field :total, Integer, null: false, resolver_method: :count_all\nend\n",
    );
    expect(await gapsOfOnlyField(queryType)).toEqual([
      "This field is resolved by count_all, which its type's ancestry doesn't define, so what it does wasn't read here",
    ]);
  });

  it("says a resolver_method worked out at run time left the field unread", async () => {
    const queryType = write(
      "app/graphql/types/query_type.rb",
      "class Types::QueryType < Types::BaseObject\n  field :total, Integer, null: false, resolver_method: pick_method\nend\n",
    );
    expect(await gapsOfOnlyField(queryType)).toEqual([
      "This field is resolved by the method pick_method, which is worked out at run time, so what it does wasn't read here",
    ]);
  });
});

describe("the extraction report", () => {
  it("counts files, units and summaries by pack, and times each phase", async () => {
    const graphqlRoot = path.join(tmpDir, "app", "graphql");
    const campaignType = write(
      "app/graphql/types/campaign_type.rb",
      "class Types::CampaignType < Types::BaseObject\n  field :id, ID, null: false\nend\n",
    );
    const notAType = write(
      "app/graphql/types/README.rb",
      "# not a graphql type\n",
    );

    let report: ExtractionReport | undefined;
    let timing: TimingReport | undefined;
    await extractRubyProject({
      files: [campaignType, notAType],
      packs: [graphqlRubyPack(graphqlRoot)],
      workspaceRoot: tmpDir,
      onExtractionReport: (r) => {
        report = r;
      },
      onTiming: (t) => {
        timing = t;
      },
    });

    expect(report?.filesWalked).toBe(2);
    expect(report?.summaries).toBe(1);
    const funnel = report?.packs.find((p) => p.pack === "graphql-ruby");
    expect(funnel?.gates).toEqual([]);
    expect(funnel?.candidateFiles).toBe(2);
    expect(funnel?.unitsDiscovered).toBe(1);
    expect(funnel?.summariesProduced).toBe(1);
    expect(funnel?.summariesBound).toBe(1);

    const phases = new Set(timing?.phases.map((phase) => phase.label));
    expect(phases).toEqual(
      new Set([
        "parse",
        "discover",
        "summarize",
        "cache.lookup",
        "cache.write",
      ]),
    );
  });

  it("blames discovery when files were found but no field matched", async () => {
    const file = write(
      "app/graphql/my_app_schema.rb",
      "class MyAppSchema < GraphQL::Schema\n  query Types::QueryType\nend\n",
    );

    let report: ExtractionReport | undefined;
    await extractRubyProject({
      files: [file],
      packs: [graphqlRubyPack(path.join(tmpDir, "app", "graphql"))],
      onExtractionReport: (r) => {
        report = r;
      },
    });

    expect(report?.summaries).toBe(0);
    expect(report?.emptyStage).toBe("discovery");
  });
});

describe("a controllerActions pattern's routing gaps", () => {
  function gapDescriptions(summaries: { gaps: { description: string }[] }[]) {
    return summaries.flatMap((s) => s.gaps.map((g) => g.description));
  }

  it("emits one gap unit per pattern, not one per controller it happens to visit", async () => {
    const orders = write(
      "app/controllers/orders_controller.rb",
      "class OrdersController < ApplicationController\n  def index\n  end\nend\n",
    );
    const items = write(
      "app/controllers/items_controller.rb",
      "class ItemsController < ApplicationController\n  def index\n  end\nend\n",
    );
    const pack = railsTestPack({
      routingGaps: () => ["routes.rb also declares mount"],
    });

    const { summaries } = await extractRubyProject({
      files: [orders, items],
      packs: [pack],
    });
    expect(gapDescriptions(summaries)).toEqual([
      "routes.rb also declares mount",
    ]);
  });

  it("calls routingGaps fresh on every run, so a second extraction with the same pack still reports it", async () => {
    const orders = write(
      "app/controllers/orders_controller.rb",
      "class OrdersController < ApplicationController\n  def index\n  end\nend\n",
    );
    const pack = railsTestPack({
      routingGaps: () => ["routes.rb also declares mount"],
    });

    const first = await extractRubyProject({ files: [orders], packs: [pack] });
    const second = await extractRubyProject({ files: [orders], packs: [pack] });
    expect(gapDescriptions(first.summaries)).toEqual([
      "routes.rb also declares mount",
    ]);
    expect(gapDescriptions(second.summaries)).toEqual([
      "routes.rb also declares mount",
    ]);
  });

  it("leaves a pack's declared library methods out of an action's effects and out of what the reach walk reports", async () => {
    const orders = write(
      "app/controllers/orders_controller.rb",
      [
        "class OrdersController < ApplicationController",
        "  def index",
        "    visible_orders(params[:id])",
        "  end",
        "",
        "  private",
        "",
        "  def visible_orders(id)",
        "    render json: id",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const pack = railsTestPack({ inheritedMethodNames: ["params", "render"] });

    const { summaries } = await extractRubyProject({
      files: [orders],
      packs: [pack],
    });
    const calleesOf = (name: string) =>
      summaries
        .filter((s) => s.identity.name === name)
        .flatMap((s) => s.transitions)
        .flatMap((t) => t.effects)
        .filter((effect) => effect.type === "invocation")
        .map((effect) => effect.callee);
    expect(calleesOf("index")).toEqual(["visible_orders"]);
    expect(calleesOf("visible_orders")).toEqual([]);
  });

  it("leaves every gap off under silent gap handling, where permissive records them", async () => {
    const orders = write(
      "app/controllers/orders_controller.rb",
      [
        "class OrdersController < ApplicationController",
        "  def index",
        "    public_send(:audit)",
        "    load_orders(@finder)",
        "  end",
        "",
        "  private",
        "",
        "  def load_orders(finder)",
        "    finder.call",
        "    public_send(:refresh)",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const pack = railsTestPack({
      routingGaps: () => ["routes.rb also declares mount"],
    });
    const gapsUnder = async (
      gapHandling: "silent" | "permissive",
    ): Promise<string[]> => {
      const { summaries } = await extractRubyProject({
        files: [orders],
        packs: [pack],
        gapHandling,
      });
      return summaries.flatMap((s) =>
        s.gaps.map((gap) => `${s.identity.name}: ${gap.description}`),
      );
    };

    expect(await gapsUnder("permissive")).toEqual([
      "index: The call to public_send goes through a value suss couldn't work out. What runs there is missing from this summary",
      "routes: routes.rb also declares mount",
      "load_orders: The call to public_send goes through a value suss couldn't work out. What runs there is missing from this summary",
      "load_orders: The call to finder.call runs through a parameter, and the callers in this run don't pass it a function by name. What runs there is missing from this summary",
    ]);
    expect(await gapsUnder("silent")).toEqual([]);
  });

  it("emits nothing when the pattern has no gap to report", async () => {
    const orders = write(
      "app/controllers/orders_controller.rb",
      "class OrdersController < ApplicationController\n  def index\n  end\nend\n",
    );
    const pack = railsTestPack({ routingGaps: () => [] });

    const { summaries } = await extractRubyProject({
      files: [orders],
      packs: [pack],
    });
    expect(gapDescriptions(summaries)).toEqual([]);
    expect(summaries.some((s) => s.kind === "module-init")).toBe(false);
  });
});

describe("what a pack's storage patterns put in the facts", () => {
  const patternFor = (
    baseClasses: string[],
    givesBack: string[],
  ): RubyPack => ({
    name: "activerecord",
    protocol: "postgresql",
    discovery: [],
    storage: [
      {
        baseClasses,
        writes: [],
        reads: [],
        givesBack,
        storageSystem: "postgresql",
      },
    ],
  });

  /** The facts a run over these packs starts from, the way the extractor puts them there. */
  const packFacts = (packs: readonly RubyPack[]): Database => {
    const db = new Database();
    addPackWords(db, packWordsOf(packs));
    return db;
  };

  it("pairs every declared method with every base class the pattern lists", () => {
    const db = packFacts([
      patternFor(["ActiveRecord::Base", "Legacy::Model"], ["find", "where"]),
    ]);

    expect(db.facts("givesBackOne").map((row) => row.map(String))).toEqual([
      ["ActiveRecord::Base", "find"],
      ["ActiveRecord::Base", ".find"],
      ["ActiveRecord::Base", "where"],
      ["ActiveRecord::Base", ".where"],
      ["Legacy::Model", "find"],
      ["Legacy::Model", ".find"],
      ["Legacy::Model", "where"],
      ["Legacy::Model", ".where"],
    ]);
  });

  it("says nothing for a pack with no storage patterns at all", () => {
    const db = packFacts([{ name: "rails", protocol: "http", discovery: [] }]);

    expect(db.size("givesBackOne")).toBe(0);
  });

  it("puts a declared pack's own words beside the ones its patterns give", () => {
    const db = packFacts([
      {
        ...patternFor(["ActiveRecord::Base"], ["find"]),
        words: {
          givesBackOne: [{ base: "Sequel::Model", method: "first" }],
          givesBackOneOfArgument: [
            { base: "Sequel::Model", method: "get", argument: 0 },
          ],
        },
      },
    ]);

    expect(db.facts("givesBackOne").map((row) => row.map(String))).toEqual([
      ["ActiveRecord::Base", "find"],
      ["ActiveRecord::Base", ".find"],
      ["Sequel::Model", "first"],
      ["Sequel::Model", ".first"],
    ]);
    expect(
      db.facts("givesBackOneOfArgument").map((row) => row.map(String)),
    ).toEqual([["Sequel::Model", "get", "0"]]);
  });

  it("keys a declared wrapper by the module it comes from and its name", () => {
    const db = packFacts([
      {
        name: "tracing",
        protocol: "http",
        discovery: [],
        transparentWrappers: [
          { module: "tracing", name: "Tracing.wrap", argument: 0 },
        ],
      },
    ]);

    expect(db.facts("unwrapsByName").map((row) => row.map(String))).toEqual([
      ["tracing", "Tracing.wrap", "0"],
    ]);
  });
});

describe("the facts for a single parsed file", () => {
  const activeRecordLike: RubyPack = {
    name: "activerecord",
    protocol: "postgresql",
    discovery: [],
    storage: [
      {
        baseClasses: ["ActiveRecord::Base"],
        writes: [],
        reads: [],
        givesBack: ["find"],
        storageSystem: "postgresql",
      },
    ],
  };

  const factsFor = async (source: string, packs: readonly RubyPack[]) => {
    const tree = await parseRuby(source);
    return factsForFile({
      file: "app/models/order.rb",
      root: tree.rootNode,
      packs,
    });
  };

  it("reads the file's own values and the packs' words in one store", async () => {
    const db = await factsFor(
      ["class Order < ActiveRecord::Base", "end", ""].join("\n"),
      [activeRecordLike],
    );

    expect(db.facts("givesBackOne").map((row) => row.map(String))).toEqual([
      ["ActiveRecord::Base", "find"],
      ["ActiveRecord::Base", ".find"],
    ]);
    expect(db.size("objectValue")).toBeGreaterThan(0);
  });

  it("settles a name on the call it was written as", async () => {
    const db = await factsFor(
      ["conn = Faraday.new", 'conn.get("/items")', ""].join("\n"),
      [],
    );

    const built = db.facts("call")[0];
    expect(built, "the construction was not recorded").toBeDefined();
    expect(writtenValueOf(db, "app/models/order.rb#conn")).toBe(
      String(built?.[0]),
    );
  });
});

describe("a transaction block that raises a class the project defines", () => {
  const packs = (): RubyPack[] => [
    {
      ...railsTestPack({
        root: path.join(tmpDir, "app", "controllers"),
        routesFor: (controller, action) => [
          { method: "GET", path: `/${controller}/${action}` },
        ],
        responseStatusCalls: [
          { name: "head", statusArgument: 0, statusKeyword: "status" },
        ],
        statusCodeNames: { ok: 200 },
        libraryExceptions: {
          "ActiveRecord::Rollback": {
            ancestors: [
              "ActiveRecord::ActiveRecordError",
              "StandardError",
              "Exception",
            ],
          },
        },
      }),
      suppressingCalls: [
        { method: "transaction", classes: ["ActiveRecord::Rollback"] },
      ],
    },
  ];

  /** Each outcome of the action, with whether its path goes through a `catch`, of the transaction or of a `rescue`. */
  async function outcomesOf(errors: string, block: string): Promise<string[]> {
    write(
      "app/controllers/application_controller.rb",
      "class ApplicationController\nend\n",
    );
    write("app/errors/errors.rb", errors);
    write(
      "app/controllers/ledgers_controller.rb",
      `class LedgersController < ApplicationController\n  def show\n    Ledger.transaction do\n${block}    end\n    head :ok\n  end\nend\n`,
    );
    const { summaries } = await extractRubyProject({
      files: findRubyFiles(tmpDir),
      packs: packs(),
      projectRoot: tmpDir,
    });
    return summaries
      .filter((one) => one.identity.name === "show")
      .flatMap((one) => one.transitions)
      .map(({ output, conditions }) => {
        const caught = conditions.some(
          (one) => one.type === "opaque" && one.sourceText === "catch",
        );
        return `${output.type}${caught ? " after catch" : ""}`;
      })
      .sort();
  }

  /** The outcomes when the block raises the class `errors` defines first. */
  function outcomesRaising(errors: string): Promise<string[]> {
    const raised = errors.split(" ")[1];
    return outcomesOf(errors, `      raise ${raised} if params[:bad]\n`);
  }

  it("gives the code after the block no catch path for a class the transaction doesn't rescue", async () => {
    expect(await outcomesRaising("class Oops < StandardError; end\n")).toEqual([
      "response",
      "throw",
    ]);
  });

  it("gives it a catch path for a class under the one the transaction rescues", async () => {
    expect(
      await outcomesRaising("class Abort < ActiveRecord::Rollback; end\n"),
    ).toEqual(["response", "response after catch"]);
  });

  it("gives it no catch path for what a rescue of another class caught and raised again", async () => {
    expect(
      await outcomesOf(
        "",
        "      begin\n        settle\n      rescue KeyError => e\n        raise e\n      end\n",
      ),
    ).toEqual(["response", "throw after catch"]);
  });
});
