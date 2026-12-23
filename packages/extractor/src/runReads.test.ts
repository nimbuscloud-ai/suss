import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
    ["none/*", "none/first.txt", true],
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

  it("tells a file from a folder with the same name", () => {
    const reads = new RunReads();
    reads.list(at("public/*"));

    fs.rmSync(at("public/images"), { recursive: true });
    write("public/images");

    expect(listingsChanged(reads.listings)).toEqual([at("public/*")]);
  });

  it("gives two checkouts with the same files the same hash", () => {
    const [here, there] = [new RunReads(), new RunReads()];
    fs.cpSync(at("public"), at("copy/public"), { recursive: true });

    here.list(at("public/**"));
    there.list(at("copy/public/**"));

    expect([...here.listings.values()]).toEqual([...there.listings.values()]);
  });
});
