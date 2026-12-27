import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { listingsChanged, RunReads } from "./runReads.js";

describe("RunReads", () => {
  let dir = "";
  const at = (name: string) => path.join(dir, name);
  const write = (name: string) => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), "");
  };

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "run-reads-")));
    write("public/robots.txt");
    write("public/images/logo.svg");
    write("public/node_modules/ui/index.js");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ["public/*", ["images", "node_modules", "robots.txt"]],
    ["public/*.txt", ["robots.txt"]],
    ["public/*.{json,txt}", ["robots.txt"]],
    ["public/**", ["images/logo.svg", "robots.txt"]],
    ["public/**/*.{svg,txt}", ["images/logo.svg", "robots.txt"]],
    ["public/**/*.svg", ["images/logo.svg"]],
    ["none/*", []],
  ])("lists %s", (glob, expected) => {
    const found = new RunReads()
      .list(at(glob))
      .map((entry) => path.relative(at("public"), entry.path));

    expect(found.sort()).toEqual(expected);
  });

  it.each([
    ["public/*", "public/orders.json", true],
    ["public/*", "public/images/banner.svg", false],
    ["public/*.txt", "public/orders.json", false],
    ["public/*.txt", "public/humans.txt", true],
    ["public/**", "public/images/banner.svg", true],
    ["public/**", "public/node_modules/ui/button.js", false],
    ["public/**/*.{json,txt}", "public/images/old/orders.json", true],
    ["public/**/*.{json,txt}", "public/images/banner.svg", false],
    ["public/**/*.{json,txt}", "public/dist/orders.json", false],
    ["none/*", "none/first.txt", true],
    ["none/**/*.txt", "none/first/names.txt", true],
  ])(
    "says whether %s lists something else once %s is there",
    (glob, file, changes) => {
      const reads = new RunReads();
      reads.list(at(glob));
      expect(listingsChanged(reads.listings)).toEqual([]);

      write(file);

      expect(listingsChanged(reads.listings)).toEqual(
        changes ? [at(glob)] : [],
      );
    },
  );

  it("lists the files of one package, without what a search for source skips", () => {
    for (const name of [
      "shop/order.graphql",
      "shop/graphql/parts/order.gql",
      "shop/build/order.graphql",
      "shop/.cache/order.graphql",
      "shop/packages/stock/package.json",
      "shop/packages/stock/graphql/stock.graphql",
    ]) {
      write(name);
    }
    const reads = new RunReads();
    const listed = reads.list(at("shop/**/*.{graphql,gql}"));

    expect(
      listed.map((entry) => path.relative(at("shop"), entry.path)).sort(),
    ).toEqual(["graphql/parts/order.gql", "order.graphql"]);

    fs.rmSync(at("shop/packages/stock/package.json"));
    expect(listingsChanged(reads.listings)).toHaveLength(1);
  });

  it.skipIf(process.getuid?.() === 0)(
    "lists the rest of a folder with one in it that suss can't list",
    () => {
      const reads = new RunReads();
      fs.chmodSync(at("public/images"), 0o000);
      const listed = reads.list(at("public/**"));
      const unchanged = listingsChanged(reads.listings);
      fs.chmodSync(at("public/images"), 0o755);

      expect(listed.map((entry) => entry.path)).toEqual([
        at("public/robots.txt"),
      ]);
      expect(unchanged).toEqual([]);
      expect(listingsChanged(reads.listings)).toEqual([at("public/**")]);
    },
  );

  it("throws when the machine has too many files open, since the folder isn't empty", () => {
    const tooMany = Object.assign(new Error("too many"), { code: "EMFILE" });
    const listing = vi.spyOn(fs, "readdirSync").mockImplementationOnce(() => {
      throw tooMany;
    });

    expect(() => new RunReads().list(at("public/*"))).toThrow(tooMany);
    listing.mockRestore();
  });

  it("tells a file from a folder with the same name", () => {
    const reads = new RunReads();
    reads.list(at("public/*"));

    fs.rmSync(at("public/images"), { recursive: true });
    write("public/images");

    expect(listingsChanged(reads.listings)).toEqual([at("public/*")]);
  });

  describe("a listing with a limit", () => {
    it.each([
      ["public/*", 3, 3],
      // Both folders count, though the listing only has files.
      ["public/**", 4, 2],
    ])("gives null for %s with more entries than that", (glob, met, listed) => {
      const reads = new RunReads();
      expect(reads.listUpTo(at(glob), met)).toHaveLength(listed);
      expect(reads.listUpTo(at(glob), met - 1)).toBeNull();
    });

    it("counts as changed when the folder passes the limit, and not when it stays past it", () => {
      const reads = new RunReads();
      reads.listUpTo(at("public/*"), 3);
      write("public/one.txt");
      expect(listingsChanged(reads.listings)).toHaveLength(1);

      const past = new RunReads();
      past.listUpTo(at("public/*"), 3);
      write("public/two.txt");
      expect(listingsChanged(past.listings)).toEqual([]);

      fs.rmSync(at("public/one.txt"));
      fs.rmSync(at("public/two.txt"));
      expect(listingsChanged(past.listings)).toHaveLength(1);
    });

    it("doesn't take the place of a full listing of the same folder", () => {
      const reads = new RunReads();
      reads.listUpTo(at("public/*"), 1);
      reads.list(at("public/*"));
      reads.listUpTo(at("public/*"), 1);
      write("public/one.txt");
      expect(listingsChanged(reads.listings)).toHaveLength(1);
    });
  });

  it("takes in what another reader of the run read", () => {
    const [run, pack] = [new RunReads(), new RunReads()];
    run.list(at("public/*"));
    const full = run.listings.get(at("public/*"));
    pack.file(at("routes.rb"));
    pack.listUpTo(at("public/*"), 9);
    pack.listUpTo(at("public/images/*"), 9);
    run.include(pack);
    expect([...run.files]).toEqual([at("routes.rb")]);
    expect([...run.listings.keys()]).toEqual([
      at("public/*"),
      at("public/images/*"),
    ]);
    expect(run.listings.get(at("public/*"))).toBe(full);
  });

  it("keeps a listing of an earlier run as it was", () => {
    const [before, now] = [new RunReads(), new RunReads()];
    before.listUpTo(at("public/*"), 1);
    for (const [glob, hash] of before.listings) {
      now.noteListing(glob, hash);
    }
    expect([...now.listings]).toEqual([...before.listings]);
  });

  it("gives two checkouts with the same files the same hash", () => {
    const [here, there] = [new RunReads(), new RunReads()];
    fs.cpSync(at("public"), at("copy/public"), { recursive: true });

    here.list(at("public/**"));
    there.list(at("copy/public/**"));

    expect([...here.listings.values()]).toEqual([...there.listings.values()]);
  });
});
