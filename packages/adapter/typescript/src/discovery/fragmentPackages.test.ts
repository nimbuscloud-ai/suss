import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Project, SyntaxKind } from "ts-morph";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { noteListedFiles } from "../listedFiles.js";
import { runReadsOf } from "../runReads.js";
import { resolveGraphqlDocument } from "./graphqlShared.js";

type Files = Readonly<Record<string, string>>;

interface Layout {
  name: string;
  files: Files;
  /** The document's fragments, printed on one line each, or why it has none. */
  found: readonly string[] | "undefined" | "ambiguous";
}

const TAG = "export const graphql = (text: string) => ({ text });\n";
const PACKAGE = '{ "name": "a-package" }\n';
const ONLY_TYPE = '{ "type": "module" }\n';

const inTypeScript = (document: string): string =>
  `import { graphql } from "./tag";\nexport const one = graphql(\`${document}\`);\n`;

const parts = (selection: string): string =>
  `fragment Parts on Order { ${selection} }\n`;

const LAYOUTS: readonly Layout[] = [
  {
    name: "its own package's fragment over another package's",
    files: {
      "shop/src/parts/order.graphql": parts("own"),
      "shared/src/parts.graphql": parts("other"),
    },
    found: ["fragment Parts on Order { own }"],
  },
  {
    name: "its own package's fragment when both are in TypeScript",
    files: {
      "shop/src/parts.ts": inTypeScript(parts("own")),
      "shared/src/parts.ts": inTypeScript(parts("other")),
    },
    found: ["fragment Parts on Order { own }"],
  },
  {
    name: "another package's when its own has none",
    files: { "shared/src/parts.graphql": parts("other") },
    found: ["fragment Parts on Order { other }"],
  },
  {
    name: "another package's when a package.json that only sets type is closer",
    files: {
      "shop/src/package.json": ONLY_TYPE,
      "shop/parts/order.graphql": parts("own"),
    },
    found: ["fragment Parts on Order { own }"],
  },
  {
    name: "neither when a package.json that only sets type is closer and the others disagree",
    files: {
      "shop/src/package.json": ONLY_TYPE,
      "shop/parts/order.graphql": parts("own"),
      "shared/src/parts.graphql": parts("other"),
    },
    found: "ambiguous",
  },
  {
    name: "neither of two other packages that disagree",
    files: {
      "shared/src/parts.graphql": parts("other"),
      "stock/src/parts.graphql": parts("third"),
    },
    found: "ambiguous",
  },
  {
    name: "neither of its own two that disagree, nor another package's",
    files: {
      "shop/src/parts/order.graphql": parts("own"),
      "shop/src/parts/sales.graphql": parts("ownToo"),
      "shared/src/parts.graphql": parts("other"),
    },
    found: "ambiguous",
  },
  {
    name: "another package's fragment over a copy in its own tests",
    files: {
      "shop/src/__tests__/order.graphql": parts("test"),
      "shared/src/parts.graphql": parts("other"),
    },
    found: ["fragment Parts on Order { other }"],
  },
  {
    name: "for a spread in another package's fragment, the one that package defines",
    files: {
      "shop/src/inner.graphql": "fragment Inner on Order { own }\n",
      "shared/src/parts.graphql": parts("...Inner"),
      "shared/src/inner.graphql": "fragment Inner on Order { other }\n",
    },
    found: [
      "fragment Parts on Order { ...Inner }",
      "fragment Inner on Order { other }",
    ],
  },
  {
    name: "for a spread in a fragment that both packages write the same, its own",
    files: {
      "shop/src/parts.graphql": parts("...Inner"),
      "shop/src/inner.graphql": "fragment Inner on Order { own }\n",
      "shared/src/parts.graphql": parts("...Inner"),
      "shared/src/inner.graphql": "fragment Inner on Order { other }\n",
    },
    found: [
      "fragment Parts on Order { ...Inner }",
      "fragment Inner on Order { own }",
    ],
  },
  {
    name: "nothing for a name that no package defines",
    files: {},
    found: "undefined",
  },
];

describe("a query that spreads a fragment takes", () => {
  let repo = "";

  beforeEach(() => {
    repo = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-fragment-packages-")),
    );
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  /** A run over `shop` that has loaded the source of the packages beside it. */
  function projectOf(files: Files): Project {
    const project = new Project();
    const all: Files = {
      "shop/package.json": PACKAGE,
      "shop/src/tag.ts": TAG,
      "shop/src/order.ts": inTypeScript("query Order { order { ...Parts } }"),
      "shared/package.json": PACKAGE,
      "shared/src/tag.ts": TAG,
      "stock/package.json": PACKAGE,
      "stock/src/tag.ts": TAG,
      ...files,
    };
    for (const [name, text] of Object.entries(all)) {
      const file = path.join(repo, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    const source = Object.keys(all)
      .filter((name) => name.endsWith(".ts"))
      .map((name) => path.join(repo, name));
    noteListedFiles(project, {
      folder: path.join(repo, "shop"),
      files: source.filter((file) => file.startsWith(path.join(repo, "shop"))),
    });
    project.addSourceFilesAtPaths(source);
    return project;
  }

  const documentIn = (project: Project) =>
    resolveGraphqlDocument(
      project
        .getSourceFileOrThrow(path.join(repo, "shop/src/order.ts"))
        .getFirstDescendantByKindOrThrow(SyntaxKind.CallExpression),
    );

  it.each(LAYOUTS)("$name", ({ files, found }) => {
    const read = documentIn(projectOf(files));

    if (typeof found === "string") {
      expect(read?.unresolvedFragments).toEqual(["Parts"]);
      expect(read?.ambiguousFragments).toEqual(
        found === "ambiguous" ? ["Parts"] : undefined,
      );
      return;
    }
    const fragments = (read?.document ?? "").split("\n\n").slice(1);
    expect(fragments.map((one) => one.replace(/\s+/g, " ").trim())).toEqual(
      found,
    );
    expect(read?.unresolvedFragments).toBeUndefined();
  });

  it("without looking for a package.json when the name is defined once", () => {
    const project = projectOf({ "shop/src/parts.graphql": parts("own") });
    documentIn(project);

    const listed = [...runReadsOf(project).listings.keys()];
    expect(listed.filter((one) => one.endsWith("package.json"))).toEqual([]);
  });
});
