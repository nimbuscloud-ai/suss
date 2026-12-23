import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Project } from "ts-morph";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { noteListedFiles } from "../listedFiles.js";
import { graphqlFilesOf } from "./graphqlFiles.js";

interface Layout {
  name: string;
  /** What is on disk, under `repo`. The run is started for `repo/shop`. */
  files: string[];
  listed: string[];
  loaded?: string[];
  found: string[];
}

const LAYOUTS: Layout[] = [
  {
    name: "a folder with no source file in it",
    files: ["shop/src/graphql/parts/order.graphql"],
    listed: ["shop/src/app.ts"],
    found: ["shop/src/graphql/parts/order.graphql"],
  },
  {
    name: "a folder beside the source folder",
    files: ["shop/graphql/order.gql"],
    listed: ["shop/src/app.ts"],
    found: ["shop/graphql/order.gql"],
  },
  {
    name: "build output, only when it has listed source",
    files: ["shop/dist/order.graphql", "shop/src/build/card.graphql"],
    listed: ["shop/src/app.ts", "shop/src/build/card.ts"],
    found: ["shop/src/build/card.graphql"],
  },
  {
    name: "a package below, only when it has listed source",
    files: [
      "shop/examples/blog/package.json",
      "shop/examples/blog/post.graphql",
      "shop/packages/stock/package.json",
      "shop/packages/stock/graphql/stock.graphql",
    ],
    listed: ["shop/src/app.ts", "shop/packages/stock/src/stock.ts"],
    found: ["shop/packages/stock/graphql/stock.graphql"],
  },
  {
    name: "a sibling package, only beside the source the run loaded",
    files: [
      "shared/package.json",
      "shared/src/parts.graphql",
      "shared/src/other/more.graphql",
    ],
    listed: ["shop/src/app.ts"],
    loaded: ["shared/src/parts.ts"],
    found: ["shared/src/parts.graphql"],
  },
  {
    name: "an installed package, not even beside a loaded file",
    files: ["shop/node_modules/ui/parts.graphql"],
    listed: ["shop/src/app.ts"],
    loaded: ["shop/node_modules/ui/index.ts"],
    found: [],
  },
];

describe("the .graphql files of a project", () => {
  let repo = "";
  const at = (file: string): string => path.join(repo, file);

  beforeEach(() => {
    repo = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-graphql-files-")),
    );
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  const write = (files: readonly string[]): void => {
    for (const file of files) {
      fs.mkdirSync(path.dirname(at(file)), { recursive: true });
      fs.writeFileSync(at(file), "");
    }
  };
  const found = (project: Project, loaded: readonly string[]): string[] =>
    graphqlFilesOf(project, loaded.map(at)).map((file) =>
      path.relative(repo, file.path),
    );

  it.each(LAYOUTS)("include $name", ({ files, listed, loaded, ...layout }) => {
    write([...files, ...listed]);
    const project = new Project();
    noteListedFiles(project, { folder: at("shop"), files: listed.map(at) });

    expect(found(project, loaded ?? [])).toEqual(layout.found);
  });

  it("are the ones beside loaded files for a project the caller made", () => {
    write(["shop/src/order.graphql", "shop/src/parts/order.graphql"]);

    expect(found(new Project(), ["shop/src/app.ts"])).toEqual([
      "shop/src/order.graphql",
    ]);
  });
});
