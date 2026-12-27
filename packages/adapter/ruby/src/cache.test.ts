/**
 * The on-disk extraction cache, exercised against a temp directory.
 *
 * Running under vitest gives the adapter a "source" code stamp, and a
 * run from source always declines to cache. `./version.js` is mocked
 * here so `adapterStamp.declineWhenRunFromSource` passes `cacheDir`
 * through unchanged. That is what puts the cache layer itself under
 * test, the same one a built CLI run reaches.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./version.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./version.js")>();
  return {
    ...actual,
    adapterStamp: {
      ...actual.adapterStamp,
      declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
    },
  };
});

vi.mock("./body/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./body/index.js")>();
  return { ...actual, bodiesOf: vi.fn(actual.bodiesOf) };
});

import { readServedBesideMetadata } from "@suss/behavioral-ir";
import { RunReads } from "@suss/extractor";

import { graphqlRubyTestPack } from "./__fixtures__/graphqlRubyPattern.js";
import {
  httpClientTestPack,
  requestCalls,
} from "./__fixtures__/httpClientRequests.js";
import {
  BEFORE_ACTION,
  railsTestPack,
} from "./__fixtures__/railsControllerPattern.js";
import { rspecTestPack } from "./__fixtures__/rspecPattern.js";
import { bodiesOf } from "./body/index.js";
import { extractRubyProject, findRubyFiles } from "./project.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { CacheDiagnostic } from "@suss/extractor";
import type { RubyPack } from "./pack.js";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-ruby-cache-"));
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

function schemaProject(): string[] {
  write(
    "app/graphql/types/campaign_type.rb",
    "class Types::CampaignType < Types::BaseObject\n  field :id, ID, null: false\nend\n",
  );
  return findRubyFiles(tmpDir);
}

function testPacks(): RubyPack[] {
  return [graphqlRubyTestPack({ root: path.join(tmpDir, "app", "graphql") })];
}

describe("extractRubyProject's on-disk cache", () => {
  it("misses the first run and hits the second over unchanged files", async () => {
    const files = schemaProject();
    const packs = testPacks();
    const diagnostics: CacheDiagnostic[] = [];
    const onCacheDiagnostic = (d: CacheDiagnostic) => diagnostics.push(d);

    const first = await extractRubyProject({
      files,
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });
    const second = await extractRubyProject({
      files,
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });

    expect(first.summaries.length).toBeGreaterThan(0);
    expect(diagnostics[0]?.kind).toBe("miss");
    expect(diagnostics[1]).toEqual({ kind: "hit" });
    expect(second.summaries).toEqual(first.summaries);
  });

  it("re-extracts the one file whose content changed and replays the rest", async () => {
    const files = schemaProject();
    const packs = testPacks();
    const diagnostics: CacheDiagnostic[] = [];
    const onCacheDiagnostic = (d: CacheDiagnostic) => diagnostics.push(d);

    await extractRubyProject({
      files,
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });
    write(
      "app/graphql/types/campaign_type.rb",
      "class Types::CampaignType < Types::BaseObject\n  field :id, ID, null: false\n  field :name, String, null: false\nend\n",
    );
    await extractRubyProject({
      files,
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });

    expect(diagnostics[1]).toEqual({
      kind: "partial",
      partial: {
        filesChanged: 1,
        filesRemoved: 0,
        rootsReused: 0,
        rootsReextracted: 1,
        rootsDeclined: 0,
        summariesReused: 0,
      },
    });
  });

  it("replays the rest when a file is added", async () => {
    const files = schemaProject();
    const packs = testPacks();
    const diagnostics: CacheDiagnostic[] = [];
    const onCacheDiagnostic = (d: CacheDiagnostic) => diagnostics.push(d);

    await extractRubyProject({
      files,
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });
    write(
      "app/graphql/types/organizer_type.rb",
      "class Types::OrganizerType < Types::BaseObject\n  field :id, ID, null: false\nend\n",
    );
    await extractRubyProject({
      files: findRubyFiles(tmpDir),
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });

    expect(diagnostics[1]?.kind).toBe("partial");
  });

  it("gives what a run without the cache gives after the file of a type's base class is added", async () => {
    const packs = testPacks();
    const run = (cacheDir?: null) =>
      extractRubyProject({
        files: findRubyFiles(tmpDir),
        packs,
        projectRoot: tmpDir,
        ...(cacheDir === null ? { cacheDir } : {}),
      });
    write(
      "app/graphql/types/campaign_type.rb",
      "module Types\n  class CampaignType < Types::BaseObject\n    field :id, ID, null: false\n    field :title, String, null: false\n\n    def title\n      object.headline\n    end\n  end\nend\n",
    );
    write("app/graphql/schema.rb", "class Schema\nend\n");
    const before = await run(null);
    await run();
    write(
      "app/graphql/types/base_object.rb",
      "module Types\n  class BaseObject < GraphQL::Schema::Object\n    field_class Types::BaseField\n  end\nend\n",
    );

    const replayed = await run();
    const fresh = await run(null);

    expect(JSON.stringify(fresh.summaries)).not.toBe(
      JSON.stringify(before.summaries),
    );
    expect(JSON.stringify(replayed.summaries)).toBe(
      JSON.stringify(fresh.summaries),
    );
  });

  it("misses with key-changed once a pack's declared version changes", async () => {
    const files = schemaProject();
    const packs = testPacks();
    const diagnostics: CacheDiagnostic[] = [];
    const onCacheDiagnostic = (d: CacheDiagnostic) => diagnostics.push(d);

    await extractRubyProject({
      files,
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });
    await extractRubyProject({
      files,
      packs: [{ ...packs[0], version: "2" }],
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });

    expect(diagnostics[1]).toEqual({ kind: "miss", missReason: "key-changed" });
  });

  it("misses with key-changed once a file a pack reads without walking changes", async () => {
    const files = schemaProject();
    const routes = write("config/routes.rb", "get 'a', to: 'a#show'\n");
    const packs = testPacks().map((pack) => ({
      ...pack,
      discoveryInputs: () => [routes],
    }));
    const diagnostics: CacheDiagnostic[] = [];
    const onCacheDiagnostic = (d: CacheDiagnostic) => diagnostics.push(d);

    await extractRubyProject({
      files,
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });
    fs.writeFileSync(routes, "get 'b', to: 'b#show'\n");
    await extractRubyProject({
      files,
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });

    expect(diagnostics[1]).toEqual({ kind: "miss", missReason: "key-changed" });
  });

  it("misses with key-changed once the gap setting changes", async () => {
    const files = schemaProject();
    const packs = testPacks();
    const diagnostics: CacheDiagnostic[] = [];
    const onCacheDiagnostic = (d: CacheDiagnostic) => diagnostics.push(d);

    await extractRubyProject({
      files,
      packs,
      projectRoot: tmpDir,
      onCacheDiagnostic,
    });
    await extractRubyProject({
      files,
      packs,
      projectRoot: tmpDir,
      gapHandling: "silent",
      onCacheDiagnostic,
    });

    expect(diagnostics[1]).toEqual({ kind: "miss", missReason: "key-changed" });
  });

  it("misses with key-changed once the directory ids are measured from changes", async () => {
    const files = schemaProject();
    const packs = testPacks();
    const cacheDir = path.join(tmpDir, ".suss", "cache");
    const diagnostics: CacheDiagnostic[] = [];
    const onCacheDiagnostic = (d: CacheDiagnostic) => diagnostics.push(d);

    await extractRubyProject({
      files,
      packs,
      projectRoot: tmpDir,
      cacheDir,
      onCacheDiagnostic,
    });
    await extractRubyProject({
      files,
      packs,
      projectRoot: path.join(tmpDir, "app"),
      cacheDir,
      onCacheDiagnostic,
    });

    expect(diagnostics[1]).toEqual({ kind: "miss", missReason: "key-changed" });
  });

  describe("a run that replays part of the entry", () => {
    const storagePack: RubyPack = {
      name: "activerecord",
      protocol: "postgresql",
      discovery: [],
      storage: [
        {
          baseClasses: ["ApplicationRecord"],
          writes: ["save", "update"],
          reads: ["where", "find", "all"],
          givesBack: ["find"],
          storageSystem: "postgresql",
        },
      ],
    };

    function shopProject(): { files: () => string[]; packs: RubyPack[] } {
      write(
        "app/models/application_record.rb",
        "class ApplicationRecord\nend\n",
      );
      write(
        "app/models/order.rb",
        "class Order < ApplicationRecord\n  def open?\n    status == 'open'\n  end\nend\n",
      );
      write("app/models/item.rb", "class Item < ApplicationRecord\nend\n");
      write(
        "app/controllers/application_controller.rb",
        "class ApplicationController\n  def current_order\n    Order.find(params[:order_id])\n  end\nend\n",
      );
      write(
        "app/controllers/orders_controller.rb",
        "class OrdersController < ApplicationController\n  def index\n    Order.where(open: true)\n  end\n\n  def show\n    current_order\n  end\nend\n",
      );
      write(
        "app/controllers/items_controller.rb",
        "class ItemsController < ApplicationController\n  def index\n    Item.all\n  end\nend\n",
      );
      write(
        "app/controllers/shop/reports_controller.rb",
        "module Shop\n  class ReportsController < ApplicationController\n    def index\n      Order.where(open: true)\n    end\n  end\nend\n",
      );
      const packs: RubyPack[] = [
        railsTestPack({
          root: path.join(tmpDir, "app", "controllers"),
          routesFor: (controller, action) => [
            { method: "GET", path: `/${controller}/${action}` },
          ],
        }),
        storagePack,
      ];
      return { files: () => findRubyFiles(tmpDir), packs };
    }

    /** A cached run and a run without the cache over the same files, each as the JSON the CLI would write. */
    async function bothRuns(
      files: string[],
      packs: RubyPack[],
      diagnostics: CacheDiagnostic[],
    ): Promise<{ cached: string; cold: string }> {
      const cached = await extractRubyProject({
        files,
        packs,
        projectRoot: tmpDir,
        onCacheDiagnostic: (d) => diagnostics.push(d),
      });
      const cold = await extractRubyProject({
        files,
        packs,
        projectRoot: tmpDir,
        cacheDir: null,
      });
      return {
        cached: JSON.stringify(cached.summaries),
        cold: JSON.stringify(cold.summaries),
      };
    }

    it("gives what a run without the cache gives after a branch is added inside an action", async () => {
      const { files, packs } = shopProject();
      const diagnostics: CacheDiagnostic[] = [];
      await bothRuns(files(), packs, diagnostics);
      write(
        "app/controllers/orders_controller.rb",
        "class OrdersController < ApplicationController\n  def index\n    return Order.all if params[:all]\n    Order.where(open: true)\n  end\n\n  def show\n    current_order\n  end\nend\n",
      );

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
      expect(diagnostics[1]?.partial?.rootsReextracted).toBe(1);
    });

    /** Each different list of paths that the routes say are served beside them. */
    function servedBesideIn(json: string): Set<string> {
      return new Set(
        (JSON.parse(json) as BehavioralSummary[]).flatMap((summary) => {
          const beside = readServedBesideMetadata(summary);
          return beside === undefined
            ? []
            : [beside.entries.map((entry) => entry.path).join()];
        }),
      );
    }

    it.each<{ name: string; more: RubyPack[]; edited: string }>([
      { name: "a run that replays files", more: [], edited: "partial" },
      {
        name: "a run with a pack that claims sub-units",
        more: [
          {
            name: "claims",
            protocol: "in-process",
            discovery: [],
            subUnits: () => [],
          },
        ],
        edited: "miss",
      },
    ])(
      "gives what a run without the cache gives after a static file is added and removed, in $name",
      async ({ more, edited }) => {
        const { files } = shopProject();
        write("public/first.txt", "");
        const rails = railsTestPack({
          root: path.join(tmpDir, "app", "controllers"),
          routesFor: (controller, action) => [
            { method: "GET", path: `/${controller}/${action}` },
          ],
        });
        const staticDirectories = [path.join(tmpDir, "public")];
        const packs = [
          { ...rails, servedBeside: { staticDirectories } },
          ...more,
        ];
        const diagnostics: CacheDiagnostic[] = [];
        const run = () => bothRuns(files(), packs, diagnostics);

        const first = await run();
        const unchanged = await run();
        const second = write("public/second.txt", "");
        const added = await run();
        const after = await run();
        fs.rmSync(second);
        const removed = await run();

        expect(servedBesideIn(first.cached)).toEqual(new Set(["/first.txt"]));
        expect(servedBesideIn(added.cached)).toEqual(
          new Set(["/first.txt,/second.txt"]),
        );
        expect(diagnostics.map((one) => one.kind)).toEqual([
          "miss",
          "hit",
          edited,
          "hit",
          edited,
        ]);
        for (const { cached, cold } of [
          first,
          unchanged,
          added,
          after,
          removed,
        ]) {
          expect(cached).toBe(cold);
        }
      },
    );

    it("gives every route the list of what the app serves beside them, before and after an action of a declared route is removed", async () => {
      const { files } = shopProject();
      const diagnostics: CacheDiagnostic[] = [];
      const pack = railsTestPack({
        root: path.join(tmpDir, "app", "controllers"),
        routesFor: (controller, action) => [
          { method: "GET", path: `/${controller}/${action}` },
        ],
        declaredRoutes: () => [
          { method: "GET", path: "/OrdersController/show", to: "orders#show" },
        ],
      });
      const packs = [{ ...pack, servedBeside: { staticDirectories: [] } }];

      const first = await bothRuns(files(), packs, diagnostics);
      const unchanged = await bothRuns(files(), packs, diagnostics);
      write(
        "app/controllers/orders_controller.rb",
        "class OrdersController < ApplicationController\n  def index\n    Order.where(open: true)\n  end\nend\n",
      );
      const edited = await bothRuns(files(), packs, diagnostics);
      const after = await bothRuns(files(), packs, diagnostics);

      expect(diagnostics.map((one) => one.kind)).toEqual([
        "miss",
        "hit",
        "partial",
        "hit",
      ]);
      expect(servedBesideIn(first.cold)).toEqual(new Set([""]));
      expect(servedBesideIn(edited.cold)).toEqual(
        new Set(["/OrdersController/show"]),
      );
      for (const { cached, cold } of [first, unchanged, edited, after]) {
        expect(cached).toBe(cold);
      }
    });

    it("keeps the number of a method when another file starts to call the first one with its name", async () => {
      const { files, packs } = shopProject();
      write(
        "app/services/totals.rb",
        "class Totals\n  def self.call(order)\n    order.name\n  end\n\n  def call(order)\n    order.total\n  end\nend\n",
      );
      write(
        "app/controllers/orders_controller.rb",
        "class OrdersController < ApplicationController\n  def index\n    Totals.new.call(params)\n  end\nend\n",
      );
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), packs, diagnostics);
      write(
        "app/controllers/items_controller.rb",
        "class ItemsController < ApplicationController\n  def index\n    Totals.call(params)\n  end\nend\n",
      );

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(before.cold).toContain("app/services/totals.rb::Totals.call@2");
      expect(before.cold).not.toContain('app/services/totals.rb::Totals.call"');
      expect(cold).toContain('app/services/totals.rb::Totals.call"');
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    it("gives what a run without the cache gives after a definition in another file shadows a name", async () => {
      const { files, packs } = shopProject();
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), packs, diagnostics);
      write(
        "app/models/item.rb",
        "class Item < ApplicationRecord\nend\n\nmodule Shop\n  class Order\n  end\nend\n",
      );

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(cold).not.toBe(before.cold);
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    it("gives what a run without the cache gives after a second assignment leaves a constant unbound", async () => {
      const { files, packs } = shopProject();
      write("app/models/limits.rb", "PageSize = 20\n");
      write(
        "app/controllers/items_controller.rb",
        "class ItemsController < ApplicationController\n  def index\n    Item.where(size: PageSize)\n  end\nend\n",
      );
      write("app/models/defaults.rb", "class Defaults\nend\n");
      const diagnostics: CacheDiagnostic[] = [];
      await bothRuns(files(), packs, diagnostics);
      write("app/models/defaults.rb", "class Defaults\nend\n\nPageSize = 50\n");

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    it("gives what a run without the cache gives after another file defines the top-level method a bare call names", async () => {
      const { files, packs } = shopProject();
      write(
        "app/controllers/items_controller.rb",
        "class ItemsController < ApplicationController\n  def index\n    audit_log\n    Item.all\n  end\nend\n",
      );
      write("app/lib/logging.rb", "def unrelated\n  1\nend\n");
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), packs, diagnostics);
      write(
        "app/lib/logging.rb",
        "def unrelated\n  1\nend\n\ndef audit_log\n  Order.where(logged: true)\nend\n",
      );

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(cold).not.toBe(before.cold);
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    it("gives what a run without the cache gives after a base class in another file defines the warn a bare call names", async () => {
      const { files, packs } = shopProject();
      write(
        "app/controllers/items_controller.rb",
        'class ItemsController < ApplicationController\n  def index\n    warn "listing"\n    Item.all\n  end\nend\n',
      );
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), packs, diagnostics);
      write(
        "app/controllers/application_controller.rb",
        "class ApplicationController\n  def current_order\n    Order.find(params[:order_id])\n  end\n\n  def warn(message)\n    message\n  end\nend\n",
      );

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(before.cold).toContain('"class":"stream-write"');
      expect(cold).not.toContain('"class":"stream-write"');
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    /** Two controllers behind a filter of their parent, whose declaration the callers edit. */
    function projectUnder(parentBody: string): {
      edit: (body: string) => void;
      files: () => string[];
      packs: RubyPack[];
    } {
      const edit = (body: string): void => {
        write(
          "app/controllers/application_controller.rb",
          `class ApplicationController\n  ${body}\n\n  private\n\n  def check = head(403)\nend\n`,
        );
      };
      edit(parentBody);
      for (const name of ["Orders", "Items"]) {
        write(
          `app/controllers/${name.toLowerCase()}_controller.rb`,
          `class ${name}Controller < ApplicationController\n  def index\n    head 200\n  end\nend\n`,
        );
      }
      const pack = railsTestPack({
        root: path.join(tmpDir, "app", "controllers"),
        routesFor: (controller, action) => [
          { method: "GET", path: `/${controller}/${action}` },
        ],
        filters: [BEFORE_ACTION],
        responseStatusCalls: [{ name: "head", statusArgument: 0 }],
      });
      return { edit, files: () => findRubyFiles(tmpDir), packs: [pack] };
    }

    for (const [name, before, after] of [
      [
        "the condition of a parent's filter changes",
        "before_action :check, if: :locked?",
        "before_action :check, if: :closed?",
      ],
      [
        "the condition of a parent's skip changes",
        "before_action :check\n  skip_before_action :check, unless: :locked?",
        "before_action :check\n  skip_before_action :check, unless: :closed?",
      ],
    ] as const) {
      it(`gives what a run without the cache gives after ${name}`, async () => {
        const { edit, files, packs } = projectUnder(before);
        const diagnostics: CacheDiagnostic[] = [];
        const first = await bothRuns(files(), packs, diagnostics);
        edit(after);

        const { cached, cold } = await bothRuns(files(), packs, diagnostics);

        // Both routes list it, on the reference to the filter and on its 403.
        const tests = (json: string, asked: string): number =>
          json.split(`"sourceText":"${asked}"`).length - 1;
        expect(tests(first.cold, "locked?")).toBe(4);
        expect(tests(cold, "closed?")).toBe(4);
        expect(tests(cold, "locked?")).toBe(0);
        expect(cached).toBe(cold);
      });
    }

    it("gives what a run without the cache gives after an edit to a model every controller reads", async () => {
      const { files, packs } = shopProject();
      const diagnostics: CacheDiagnostic[] = [];
      await bothRuns(files(), packs, diagnostics);
      write(
        "app/models/order.rb",
        "class Order < ApplicationRecord\n  def open?\n    return false if archived?\n    status == 'open'\n  end\nend\n",
      );

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    /** A pack whose routing goes by which files a folder has. The run doesn't walk those files, so only the listing changes. */
    function routedByFolder(): RubyPack {
      const reads = new RunReads();
      return railsTestPack({
        root: path.join(tmpDir, "app", "controllers"),
        routesFor: (controller, action) =>
          reads
            .list(path.join(tmpDir, "config/routes/*"))
            .some((one) => path.basename(one.path) === `${controller}.txt`)
            ? [{ method: "GET", path: `/${controller}/${action}` }]
            : [],
        routingReads: () => reads,
      });
    }

    it.each([
      [
        "added",
        () => {
          write("config/routes/OrdersController.txt", "");
        },
      ],
      [
        "removed",
        () => fs.rmSync(path.join(tmpDir, "config/routes/ItemsController.txt")),
      ],
    ])(
      "reads a controller again after the routes file for it is %s",
      async (_what, edit) => {
        const { files } = shopProject();
        write("config/routes/ItemsController.txt", "");
        const diagnostics: CacheDiagnostic[] = [];
        const before = await bothRuns(files(), [routedByFolder()], diagnostics);
        const same = await bothRuns(files(), [routedByFolder()], diagnostics);
        edit();

        const after = await bothRuns(files(), [routedByFolder()], diagnostics);

        expect(same.cached).toBe(before.cold);
        expect(after.cold).not.toBe(before.cold);
        expect(after.cached).toBe(after.cold);
        expect(diagnostics.map((one) => one.kind)).toEqual([
          "miss",
          "hit",
          "partial",
        ]);
      },
    );

    it("gives what a run without the cache gives after a model a controller named is added", async () => {
      const { files, packs } = shopProject();
      write(
        "app/controllers/items_controller.rb",
        "class ItemsController < ApplicationController\n  def index\n    Invoice.where(open: true)\n  end\nend\n",
      );
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), packs, diagnostics);
      write(
        "app/models/invoice.rb",
        "class Invoice < ApplicationRecord\nend\n",
      );

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(cold).not.toBe(before.cold);
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    it("gives what a run without the cache gives after a model a controller read is removed", async () => {
      const { files, packs } = shopProject();
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), packs, diagnostics);
      fs.rmSync(path.join(tmpDir, "app/models/item.rb"));

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(cold).not.toBe(before.cold);
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    it("gives what a run without the cache gives after the file of a controller's base class is added", async () => {
      const { files, packs } = shopProject();
      write(
        "app/controllers/accounts_controller.rb",
        "class AccountsController < AdminController\n  def index\n    current_account\n  end\nend\n",
      );
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), packs, diagnostics);
      write(
        "app/controllers/admin_controller.rb",
        "class AdminController < ApplicationController\n  def current_account\n    Item.find(params[:id])\n  end\nend\n",
      );

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(cold).not.toBe(before.cold);
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    it("gives what a run without the cache gives after a file is added that shadows a constant", async () => {
      const { files, packs } = shopProject();
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), packs, diagnostics);
      write(
        "app/models/shop/order.rb",
        "module Shop\n  class Order\n  end\nend\n",
      );

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(cold).not.toBe(before.cold);
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    /** Two controllers, both of which may inherit a filter from the base, so the first one claims its unit. */
    function filteredProject(firstInherits: boolean): {
      files: () => string[];
      packs: RubyPack[];
    } {
      const { files, packs } = shopProject();
      write(
        "app/controllers/application_controller.rb",
        "class ApplicationController\n  before_action :authenticate\n\n  private\n\n  def authenticate\n    Order.find(1)\n  end\nend\n",
      );
      writeAccounts(firstInherits);
      write(
        "app/controllers/billing_controller.rb",
        "class BillingController < ApplicationController\n  def index\n    Order.all\n  end\nend\n",
      );
      const withFilters: RubyPack[] = [
        railsTestPack({
          root: path.join(tmpDir, "app", "controllers"),
          routesFor: (controller, action) => [
            { method: "GET", path: `/${controller}/${action}` },
          ],
          filters: [{ name: "before_action", methodFrom: "argument" }],
        }),
        ...packs.slice(1),
      ];
      return { files, packs: withFilters };
    }

    function writeAccounts(inherits: boolean): void {
      write(
        "app/controllers/accounts_controller.rb",
        `class AccountsController < ${inherits ? "ApplicationController" : "ActionController::Base"}\n  def index\n    Item.all\n  end\nend\n`,
      );
    }

    it("discovers a later file again when an earlier one stops claiming a unit it shared", async () => {
      const { files, packs } = filteredProject(true);
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), packs, diagnostics);
      writeAccounts(false);

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(cold).not.toBe(before.cold);
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.partial?.rootsReextracted).toBe(2);
    });

    it("drops a unit from a replayed file when an earlier file starts claiming it", async () => {
      const { files, packs } = filteredProject(false);
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), packs, diagnostics);
      writeAccounts(true);

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(cold).not.toBe(before.cold);
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    it("gives what a run without the cache gives after a helper that reads the environment changes", async () => {
      const { files, packs } = shopProject();
      write(
        "app/lib/settings.rb",
        "def setting(name)\n  ENV.fetch(name)\nend\n",
      );
      write(
        "app/controllers/items_controller.rb",
        'class ItemsController < ApplicationController\n  def index\n    setting("PAGE_SIZE")\n    Item.all\n  end\nend\n',
      );
      const diagnostics: CacheDiagnostic[] = [];
      await bothRuns(files(), packs, diagnostics);
      write(
        "app/controllers/orders_controller.rb",
        "class OrdersController < ApplicationController\n  def index\n    Order.all\n  end\nend\n",
      );
      const unrelated = await bothRuns(files(), packs, diagnostics);
      write(
        "app/lib/settings.rb",
        'def setting(name)\n  ENV.fetch(name, "10")\nend\n',
      );

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(unrelated.cached).toBe(unrelated.cold);
      expect(cold).not.toBe(unrelated.cold);
      expect(cached).toBe(cold);
    });

    const READS_SETTING =
      'module Settings\n  def self.setting(prefix, name, suffix = "")\n    ENV.fetch("#{prefix}_#{name}#{suffix}")\n  end\nend\n';
    const asksFor = (name: string) =>
      `class ItemsController < ApplicationController\n  def index\n    Regional.regional("${name}")\n    Item.all\n  end\nend\n`;

    it.each<[string, string, string, string]>([
      [
        "the text an action two files away passes changes",
        "app/controllers/items_controller.rb",
        asksFor("ZONE"),
        "APP_ZONE",
      ],
      [
        "a constant that a helper on the way passes changes",
        "app/lib/prefix.rb",
        'module Prefix\n  NAME = "WEB"\nend\n',
        "WEB_REGION",
      ],
      [
        "a default in the method that reads the variable changes",
        "app/lib/settings.rb",
        READS_SETTING.replace('""', '"_V2"'),
        "APP_REGION_V2",
      ],
    ])(
      "gives what a run without the cache gives after %s",
      async (_, edited, text, variable) => {
        const { files, packs } = shopProject();
        write("app/lib/prefix.rb", 'module Prefix\n  NAME = "APP"\nend\n');
        write("app/lib/settings.rb", READS_SETTING);
        write(
          "app/lib/regional.rb",
          "module Regional\n  def self.regional(name)\n    Settings.setting(Prefix::NAME, name)\n  end\nend\n",
        );
        write("app/controllers/items_controller.rb", asksFor("REGION"));
        const diagnostics: CacheDiagnostic[] = [];
        const before = await bothRuns(files(), packs, diagnostics);
        write(edited, text);

        const { cached, cold } = await bothRuns(files(), packs, diagnostics);

        expect(before.cold).toContain('"name":"APP_REGION"');
        expect(cold).toContain(`"name":"${variable}"`);
        expect(cached).toBe(cold);
        expect(diagnostics[1]?.kind).toBe("partial");
      },
    );

    it("gives what a run without the cache gives after a parameter's default reads another variable", async () => {
      const { files, packs } = shopProject();
      const settings = (variable: string) =>
        `module Settings\n  def self.host(name = ENV["${variable}"])\n    name\n  end\nend\n`;
      write("app/lib/settings.rb", settings("SHOP_HOST"));
      write(
        "app/controllers/items_controller.rb",
        "class ItemsController < ApplicationController\n  def index\n    Settings.host\n    Item.all\n  end\nend\n",
      );
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), packs, diagnostics);
      write("app/lib/settings.rb", settings("SHOP_NAME"));

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(before.cold).toContain('"name":"SHOP_HOST"');
      expect(cold).toContain('"name":"SHOP_NAME"');
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    it("reads a guard again for each method that has it, after another file defines a constant named ENV", async () => {
      const { files, packs } = shopProject();
      const page = (name: string) =>
        `  def self.${name}\n    raise "SIZE" unless PAGE_SIZE\n    resize(ENV["SIZE"])\n  end\n`;
      const settings = (constant: string) =>
        `class Pages\n  ${constant} = { "SIZE" => "10" }\nend\n`;
      write("app/lib/settings.rb", settings("DEFAULTS"));
      write(
        "app/lib/pages.rb",
        `class Pages\n  PAGE_SIZE = ENV["SIZE"]\n\n${page("first_page")}\n${page("next_page")}end\n`,
      );
      write(
        "app/controllers/items_controller.rb",
        "class ItemsController < ApplicationController\n  def index\n    Pages.first_page\n    Pages.next_page\n    Item.all\n  end\nend\n",
      );
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), packs, diagnostics);
      write("app/lib/settings.rb", settings("ENV"));

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      const requiredIn = (summaries: string) =>
        ["first_page", "next_page"].map((name) =>
          JSON.stringify(
            JSON.parse(summaries).filter((one: BehavioralSummary) =>
              one.identity.name.endsWith(name),
            ),
          ).includes('"name":"SIZE","defaulted":false}'),
        );
      expect(requiredIn(before.cold)).toEqual([true, true]);
      expect(requiredIn(cold)).toEqual([false, false]);
      expect(diagnostics[1]?.kind).toBe("partial");
      expect(cached).toBe(cold);
    });

    it("stops reading Net::HTTP as the library's in every method that uses it, after another file defines Net", async () => {
      const { files, packs } = shopProject();
      const withClient = [
        ...packs,
        httpClientTestPack(requestCalls({ constant: "Net::HTTP" })),
      ];
      const call = (name: string) =>
        `    def self.${name}\n      CLIENT.get("/${name}")\n    end\n`;
      write(
        "app/lib/pages.rb",
        `module Shop\n  class Pages\n    CLIENT = Net::HTTP\n\n${call("first")}\n${call("second")}  end\nend\n`,
      );
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), withClient, diagnostics);
      write("app/lib/net.rb", "module Shop\n  module Net\n  end\nend\n");

      const { cached, cold } = await bothRuns(files(), withClient, diagnostics);

      const requested = (summaries: string) =>
        ["/first", "/second"].filter((path) =>
          summaries.includes(`"path":"${path}"`),
        );
      expect(requested(before.cold)).toEqual(["/first", "/second"]);
      expect(requested(cold)).toEqual([]);
      expect(diagnostics[1]?.kind).toBe("partial");
      expect(cached).toBe(cold);
    });

    it("gives what a run without the cache gives after a method a body calls starts reading the environment", async () => {
      const { files, packs } = shopProject();
      const settings = (label: string) =>
        `module Settings\n  def self.setting(name)\n    ENV.fetch(name)\n  end\n\n  def self.label(name)\n    ${label}\n  end\nend\n`;
      write("app/lib/settings.rb", settings("name"));
      write(
        "app/controllers/items_controller.rb",
        'class ItemsController < ApplicationController\n  def index\n    Settings.label("PAGE_SIZE")\n    Item.all\n  end\nend\n',
      );
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), packs, diagnostics);
      write("app/lib/settings.rb", settings("ENV[name]"));

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(before.cold).not.toContain('"name":"PAGE_SIZE"');
      expect(cold).toContain('"name":"PAGE_SIZE"');
      expect(cached).toBe(cold);
    });

    it("calls a subscript's method after a class in another file starts to define it, and stops once it's gone", async () => {
      const { files, packs } = shopProject();
      const settings = (method: string) =>
        `class Settings\n  def ${method}(name)\n    ENV.fetch("PAGE_SIZE")\n  end\nend\n`;
      write("app/lib/settings.rb", settings("get"));
      write(
        "app/controllers/items_controller.rb",
        'class ItemsController < ApplicationController\n  def index\n    config = Settings.new\n    render json: config["PAGE_SIZE"]\n  end\nend\n',
      );
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), packs, diagnostics);
      write("app/lib/settings.rb", settings("[]"));
      const during = await bothRuns(files(), packs, diagnostics);
      write("app/lib/settings.rb", settings("get"));
      const after = await bothRuns(files(), packs, diagnostics);

      expect(before.cold).not.toContain('"callee":"config.[]"');
      expect(during.cold).toContain('"callee":"config.[]"');
      expect(during.cached).toBe(during.cold);
      expect(after.cached).toBe(after.cold);
      expect(after.cold).toBe(before.cold);
    });

    it("gives what a run without the cache gives after the names a class defines at load time change", async () => {
      const { files, packs } = shopProject();
      const dynamicOrder = (states: string) =>
        `class Order < ApplicationRecord\n  %w[${states}].each do |state|\n    define_method("#{state}?") { status == state }\n  end\nend\n`;
      write("app/models/order.rb", dynamicOrder("open closed"));
      write(
        "app/controllers/orders_controller.rb",
        "class OrdersController < ApplicationController\n  def index\n    order = Order.find(1)\n    order.archived?\n    items.each(&method(:show_item))\n  end\n\n  def show_item(item)\n    item\n  end\nend\n",
      );
      const diagnostics: CacheDiagnostic[] = [];
      await bothRuns(files(), packs, diagnostics);
      write(
        "app/controllers/items_controller.rb",
        "class ItemsController < ApplicationController\n  def index\n    Item.where(open: true)\n  end\nend\n",
      );
      const unrelated = await bothRuns(files(), packs, diagnostics);
      write("app/models/order.rb", dynamicOrder("open closed archived"));

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(unrelated.cached).toBe(unrelated.cold);
      expect(cached).toBe(cold);
    });

    it("gives what a run without the cache gives after a constant that a file passes on as it loads changes", async () => {
      const { files, packs } = shopProject();
      const limit = (rows: number) => `module Limits\n  ROWS = ${rows}\nend\n`;
      write("lib/limits.rb", limit(20));
      write(
        "lib/ledger.rb",
        "class Ledger\n  def self.open(rows)\n    rows\n  end\nend\n",
      );
      write("lib/boot.rb", "Ledger.open(Limits::ROWS)\n");
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), packs, diagnostics);
      write("lib/limits.rb", limit(50));

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(before.cached).toContain('"value":20');
      expect(cached).toContain('"value":50');
      expect(cached).toBe(cold);
    });

    it("gives what a run without the cache gives when a spec example's let block changes", async () => {
      const { files, packs } = shopProject();
      const orderSpec = (value: string) =>
        `describe Order do\n  let(:order) { ${value} }\n  it "opens" do\n    order\n  end\nend\n`;
      write("spec/models/order_spec.rb", orderSpec("Order.find(1)"));
      write(
        "spec/models/item_spec.rb",
        'describe Item do\n  it "lists" do\n    Item.all\n  end\nend\n',
      );
      const withTests = [...packs, rspecTestPack()];
      const diagnostics: CacheDiagnostic[] = [];
      await bothRuns(files(), withTests, diagnostics);
      write("spec/models/order_spec.rb", orderSpec("Order.new.open?"));

      const { cached, cold } = await bothRuns(files(), withTests, diagnostics);

      expect(cold).toContain("Order.new.open?");
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    it("gives what a run without the cache gives when a chain moves within its file", async () => {
      const { files, packs } = shopProject();
      const controller =
        "class ItemsController < ApplicationController\n  def index\n    Item.where(id: 1).update(copy: Item.where(id: 2))\n    shelf.sort(1)\n  end\n\n  private\n\n  def shelf\n    Item.all\n  end\nend\n";
      write("app/controllers/items_controller.rb", controller);
      const diagnostics: CacheDiagnostic[] = [];
      await bothRuns(files(), packs, diagnostics);
      write("app/controllers/items_controller.rb", `# Items.\n${controller}`);

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(cold).toContain("ItemsController.shelf");
      expect(cached).toBe(cold);
      expect(diagnostics[1]?.kind).toBe("partial");
    });

    const CONTEXT_SPEC =
      'describe Order do\n  include_context "with a vault"\n  it "reopens" do\n    Order.all\n  end\nend\n';

    const SHARED_GROUPS = [
      [
        "a hook with a bare chain and nothing else",
        'RSpec.shared_context "with a vault" do\n  before { vault.unlock(1) }\nend\n',
        CONTEXT_SPEC,
      ],
      [
        "a hook whose chain starts at a bare name",
        'RSpec.shared_context "with a vault" do\n  before { report(vault, vault.unlock(1)) }\nend\n',
        CONTEXT_SPEC,
      ],
      [
        "a hook with two calls of one text on a line",
        'RSpec.shared_context "with a vault" do\n  before { Order.where(id: 1).update(copy: Order.where(id: 2)) }\nend\n',
        CONTEXT_SPEC,
      ],
      [
        "a value the example reads",
        'RSpec.shared_context "with a vault" do\n  let(:opened) { report(vault, vault.unlock(1)) }\nend\n',
        CONTEXT_SPEC.replace("Order.all", "opened"),
      ],
      [
        "an example of its own",
        'RSpec.shared_examples "with a vault" do\n  it "reopens" do\n    report(vault, vault.unlock(1))\n  end\nend\n',
        'describe Order do\n  it_behaves_like "with a vault"\nend\n',
      ],
    ] as const;

    /** The calls the one example reports, as their text and the line each starts on. */
    function exampleCallsIn(summaries: string): string[] {
      const units = JSON.parse(summaries) as BehavioralSummary[];
      const example = units.find((unit) =>
        unit.identity.name.includes("reopens"),
      );
      return (example?.transitions ?? []).flatMap((transition) =>
        transition.effects.flatMap((effect) =>
          effect.type === "invocation"
            ? [`${effect.callee}@${effect.location?.start}`]
            : [],
        ),
      );
    }

    async function afterEditing(
      shared: string,
      spec: string,
      edit: (text: string) => string,
    ) {
      const { files, packs } = shopProject();
      write("spec/support/vault.rb", shared);
      write("spec/models/order_spec.rb", spec);
      const withTests = [...packs, rspecTestPack()];
      const diagnostics: CacheDiagnostic[] = [];
      const before = await bothRuns(files(), withTests, diagnostics);
      write("spec/support/vault.rb", edit(shared));
      const after = await bothRuns(files(), withTests, diagnostics);
      return { before, after, partial: diagnostics[1] };
    }

    it.each(SHARED_GROUPS)(
      "gives what a run without the cache gives when another file's shared group moves %s",
      async (_what, shared, spec) => {
        const { before, after, partial } = await afterEditing(
          shared,
          spec,
          (text) => `# Shared.\n\n${text}`,
        );

        expect(before.cached).toBe(before.cold);
        expect(exampleCallsIn(before.cold).join()).toMatch(
          /unlock@2|update@2|report@[23]/,
        );
        expect(exampleCallsIn(after.cold)).not.toEqual(
          exampleCallsIn(before.cold),
        );
        expect(exampleCallsIn(after.cached)).toEqual(
          exampleCallsIn(after.cold),
        );
        expect(after.cached).toBe(after.cold);
        expect(partial?.kind).toBe("partial");
      },
    );

    it.each(SHARED_GROUPS)(
      "gives what a run without the cache gives when another file's shared group gains a call beside %s",
      async (_what, shared, spec) => {
        const { after, partial } = await afterEditing(shared, spec, (text) =>
          text.replace(/end\n$/, "  before { audit(vault) }\nend\n"),
        );

        expect(exampleCallsIn(after.cold).join()).toContain("audit@");
        expect(exampleCallsIn(after.cached)).toEqual(
          exampleCallsIn(after.cold),
        );
        expect(after.cached).toBe(after.cold);
        expect(partial?.kind).toBe("partial");
      },
    );

    /** Changes by hand the file records the runs so far stored. */
    function editRecords(
      edit: (metas: ReturnType<typeof JSON.parse>[]) => void,
    ): void {
      const cacheDir = path.join(tmpDir, ".suss", "cache");
      const entry = fs
        .readdirSync(cacheDir)
        .find((name) => name.startsWith("key-")) as string;
      const records = fs
        .readdirSync(path.join(cacheDir, entry, "records"), {
          recursive: true,
          withFileTypes: true,
        })
        .filter((found) => found.isFile())
        .map((found) => {
          const file = path.join(found.parentPath, found.name);
          return { file, record: JSON.parse(fs.readFileSync(file, "utf8")) };
        });
      edit(records.map(({ record }) => record.meta));
      for (const { file, record } of records) {
        fs.writeFileSync(file, JSON.stringify(record));
      }
    }

    it.each([
      ["a method the walk followed", "walked"],
      ["a method a unit starts from", "seed"],
    ])(
      "starts over when %s is no longer where the entry says",
      async (_what, part) => {
        const { files, packs } = shopProject();
        const diagnostics: CacheDiagnostic[] = [];
        await bothRuns(files(), packs, diagnostics);
        editRecords((metas) => {
          const moved = new Set<string>();
          for (const meta of metas) {
            for (const unit of part === "seed" ? meta.units : []) {
              if (unit.seed !== undefined) {
                moved.add(unit.seed.key);
                unit.seed.key = `${unit.seed.key}9`;
              }
            }
          }
          for (const meta of metas) {
            for (const walk of meta.walked) {
              for (const target of part === "walked"
                ? walk.scan.followed
                : []) {
                target.key = `${target.key}9`;
              }
              // The walk record moves with the seed, so the record still replays.
              if (moved.has(walk.key)) {
                walk.key = `${walk.key}9`;
              }
            }
          }
        });
        write(
          "app/controllers/items_controller.rb",
          "class ItemsController < ApplicationController\n  def index\n    Item.where(open: true)\n  end\nend\n",
        );

        const { cached, cold } = await bothRuns(files(), packs, diagnostics);

        expect(cached).toBe(cold);
        expect(diagnostics[1]).toEqual({
          kind: "miss",
          missReason: "files-changed",
        });
      },
    );

    it("doesn't read the names of a file again when only another file changed", async () => {
      const { files, packs } = shopProject();
      const orders = write(
        "app/controllers/orders_controller.rb",
        "class OrdersController < ApplicationController\n  def index\n    found = Item.all\n    found = Order.find(1)\n    found.open?\n  end\nend\n",
      );
      const before = await bothRuns(files(), packs, []);
      write(
        "app/models/order.rb",
        "class Order < ApplicationRecord\n  def open?\n    Item.all.any?\n  end\nend\n",
      );
      const options = { files: files(), packs, projectRoot: tmpDir };
      vi.mocked(bodiesOf).mockClear();

      const cached = await extractRubyProject(options);
      const read = vi.mocked(bodiesOf).mock.calls.map(([, file]) => file);
      const cold = await extractRubyProject({ ...options, cacheDir: null });

      expect(cached.summaries).toEqual(cold.summaries);
      expect(JSON.stringify(cold.summaries)).not.toBe(before.cold);
      expect(read).not.toContain(orders);
      expect(vi.mocked(bodiesOf)).toHaveBeenCalledWith(
        expect.anything(),
        orders,
      );
    });

    it("runs another method on a local once a file it isn't written in returns something else", async () => {
      const store = (method: string) =>
        `class ApplicationController\n  def current_store\n    ${method}.new\n  end\nend\n`;
      const { files, packs } = shopProject();
      write(
        "app/controllers/orders_controller.rb",
        "class OrdersController < ApplicationController\n  def index\n    found = nil\n    found = current_store\n    found.list\n  end\nend\n",
      );
      write("app/lib/open.rb", "class Open\n  def list\n    1\n  end\nend\n");
      write(
        "app/lib/closed.rb",
        "class Closed\n  def list\n    2\n  end\nend\n",
      );
      write("app/controllers/application_controller.rb", store("Open"));
      const before = await bothRuns(files(), packs, []);
      write("app/controllers/application_controller.rb", store("Closed"));

      const { cached, cold } = await bothRuns(files(), packs, []);

      expect(before.cold).toContain('"summary":"app/lib/open.rb::Open.list"');
      expect(cold).toContain('"summary":"app/lib/closed.rb::Closed.list"');
      expect(cached).toBe(cold);
    });

    it("hits after a file is written again with the same content", async () => {
      const { files, packs } = shopProject();
      const diagnostics: CacheDiagnostic[] = [];
      await bothRuns(files(), packs, diagnostics);
      const order = path.join(tmpDir, "app", "models", "order.rb");
      const later = new Date(Date.now() + 5000);
      fs.utimesSync(order, later, later);

      const { cached, cold } = await bothRuns(files(), packs, diagnostics);

      expect(cached).toBe(cold);
      expect(diagnostics[1]).toEqual({ kind: "hit" });
    });
  });

  it("never writes an entry when cacheDir is null", async () => {
    const files = schemaProject();
    const packs = testPacks();

    await extractRubyProject({
      files,
      packs,
      projectRoot: tmpDir,
      cacheDir: null,
    });
    await extractRubyProject({
      files,
      packs,
      projectRoot: tmpDir,
      cacheDir: null,
    });

    expect(fs.existsSync(path.join(tmpDir, ".suss", "cache"))).toBe(false);
  });
});

describe("a cached run over an action whose rescue lists the parent of what it raises", () => {
  const packs = (): RubyPack[] => [
    railsTestPack({
      root: path.join(tmpDir, "app", "controllers"),
      routesFor: (controller, action) => [
        { method: "GET", path: `/${controller}/${action}` },
      ],
      responseStatusCalls: [
        { name: "head", statusArgument: 0, statusKeyword: "status" },
      ],
      statusCodeNames: { ok: 200, conflict: 409, gone: 410 },
    }),
  ];

  const controller = (fallback: string) =>
    `class GrovesController < ApplicationController\n  def show\n    raise Lost if params[:id] == "lost"\n    head :ok\n  rescue Missing\n    head :${fallback}\n  end\nend\n`;

  function caughtProject(): void {
    write(
      "app/controllers/application_controller.rb",
      "class ApplicationController\nend\n",
    );
    write("app/errors/missing.rb", "class Missing < StandardError; end\n");
    write("app/errors/lost.rb", "class Lost < Missing; end\n");
    write("app/controllers/groves_controller.rb", controller("conflict"));
  }

  const run = (cacheDir?: null) =>
    extractRubyProject({
      files: findRubyFiles(tmpDir),
      packs: packs(),
      projectRoot: tmpDir,
      ...(cacheDir === null ? { cacheDir } : {}),
    });

  const outcomes = (summaries: readonly BehavioralSummary[]) =>
    summaries
      .filter((one) => one.identity.name === "show")
      .flatMap((one) => one.transitions)
      .map(({ output }) =>
        output.type === "response" && output.statusCode?.type === "literal"
          ? output.statusCode.value
          : output.type,
      );

  it("gives a cold run's summaries on a warm run", async () => {
    caughtProject();
    const cold = await run();
    const warm = await run();

    expect(warm.summaries).toEqual(cold.summaries);
  });

  it("gives what a run without the cache gives after the action's file changes", async () => {
    caughtProject();
    await run();
    write("app/controllers/groves_controller.rb", controller("gone"));
    const replayed = await run();
    const fresh = await run(null);

    expect(replayed.summaries).toEqual(fresh.summaries);
  });

  it("gives what a run without the cache gives after the raised class's parent changes in another file", async () => {
    caughtProject();
    const before = await run(null);
    await run();
    write("app/errors/lost.rb", "class Lost < StandardError; end\n");
    const replayed = await run();
    const fresh = await run(null);

    expect(outcomes(before.summaries)).not.toContain("throw");
    expect(outcomes(fresh.summaries)).toContain("throw");
    expect(replayed.summaries).toEqual(fresh.summaries);
  });
});

describe("a cached run over an action that raises in the block of a call a pack lists from a gem version", () => {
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
      }),
      suppressingCalls: [
        {
          method: "find_or_create_by",
          classes: ["ActiveRecord::Rollback"],
          runsBlock: "sometimes",
          from: { gem: "activerecord", version: "7.2" },
        },
      ],
    },
  ];

  function ledgerProject(): void {
    write(
      "app/controllers/application_controller.rb",
      "class ApplicationController\nend\n",
    );
    write(
      "app/controllers/ledgers_controller.rb",
      "class LedgersController < ApplicationController\n  def show\n    Ledger.find_or_create_by(name: params[:name]) do\n      raise ActiveRecord::Rollback\n    end\n    head :ok\n  end\nend\n",
    );
  }

  const lockActiveRecordAt = (version: string) =>
    write(
      "Gemfile.lock",
      `GEM\n  remote: https://rubygems.org/\n  specs:\n    activerecord (${version})\n\nDEPENDENCIES\n  activerecord\n`,
    );

  const run = (cacheDir?: null) =>
    extractRubyProject({
      files: findRubyFiles(tmpDir),
      packs: packs(),
      projectRoot: tmpDir,
      ...(cacheDir === null ? { cacheDir } : {}),
    });

  const outputs = (summaries: readonly BehavioralSummary[]) =>
    summaries
      .filter((one) => one.identity.name === "show")
      .flatMap((one) => one.transitions)
      .map(({ output }) => output.type);

  it("reads the version from the project's Gemfile.lock", async () => {
    ledgerProject();
    lockActiveRecordAt("6.1.7.10");
    const before = await run(null);
    lockActiveRecordAt("7.2.3.1");
    const after = await run(null);

    expect(outputs(before.summaries)).toContain("throw");
    expect(outputs(after.summaries)).not.toContain("throw");
  });

  it("gives what a run without the cache gives after the locked version changes", async () => {
    ledgerProject();
    lockActiveRecordAt("7.2.3.1");
    await run();
    lockActiveRecordAt("6.1.7.10");
    const replayed = await run();
    const fresh = await run(null);

    expect(outputs(fresh.summaries)).toContain("throw");
    expect(replayed.summaries).toEqual(fresh.summaries);
  });
});
