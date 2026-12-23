import { type Node, Project, SyntaxKind } from "ts-morph";
import { describe, expect, it, vi } from "vitest";

import { noteListedFiles } from "../listedFiles.js";
import { resolveGraphqlDocument } from "./graphqlShared.js";
import { unloadedFragmentSources } from "./unloadedFragments.js";

type Files = Readonly<Record<string, string>>;

const TAG = "export const graphql = (text: string) => ({ text });\n";

const query = (selection: string, module = "./tag"): string =>
  `import { graphql } from "${module}";
export const query = graphql(\`query Order { order { ${selection} } }\`);
`;

const parts = (fragment: string): string =>
  `import { graphql } from "./tag";
export const parts = graphql(\`${fragment}\`);
`;

/** A project whose tsconfig lists every one of `files`, with only `loaded` in it. */
function projectOf(files: Files, loaded: readonly string[]): Project {
  const project = new Project({ useInMemoryFileSystem: true });
  for (const [name, text] of Object.entries(files)) {
    project.getFileSystem().writeFileSync(`/app/${name}`, text);
  }
  noteListedFiles(project, {
    files: Object.keys(files).map((name) => `/app/${name}`),
  });
  for (const name of loaded) {
    project.addSourceFileAtPath(`/app/${name}`);
  }
  return project;
}

const taggedIn = (project: Project, name: string): Node =>
  project
    .getSourceFileOrThrow(`/app/${name}`)
    .getFirstDescendantByKindOrThrow(SyntaxKind.CallExpression);

const documentIn = (project: Project, name: string): string | undefined =>
  resolveGraphqlDocument(taggedIn(project, name))?.document;

/** Which files are read from here on, one entry for every time. */
function readsOf(project: Project): string[] {
  const names: string[] = [];
  const fileSystem = project.getFileSystem();
  const read = fileSystem.readFileSync.bind(fileSystem);
  vi.spyOn(fileSystem, "readFileSync").mockImplementation((file, encoding) => {
    names.push(file.replace("/app/", ""));
    return read(file, encoding);
  });
  return names;
}

describe("unloadedFragmentSources", () => {
  it("parses the listed files that could define a fragment and aren't loaded", () => {
    const fragment = parts("fragment Parts on Order { id }");
    const project = projectOf(
      {
        "loaded.ts": fragment,
        "parts.ts": fragment,
        "partsView.tsx": fragment,
        "parts.d.ts": fragment,
        "node_modules/shop/parts.ts": fragment,
        "plain.ts": 'export const kind = "fragment";\n',
      },
      ["loaded.ts"],
    );
    noteListedFiles(project, {
      files: [
        ...["loaded.ts", "parts.ts", "partsView.tsx", "parts.d.ts"],
        ...["node_modules/shop/parts.ts", "plain.ts", "gone.ts"],
      ].map((name) => `/app/${name}`),
    });

    const found = unloadedFragmentSources(project, new Set(["/app/loaded.ts"]));

    expect(found.map((one) => one.getFilePath())).toEqual([
      "/app/parts.ts",
      "/app/partsView.tsx",
    ]);
    expect(project.getSourceFiles()).toHaveLength(1);
  });
});

describe("a query that spreads a fragment from a file the run didn't load", () => {
  const FILES: Files = {
    "tag.ts": TAG,
    "order.ts": query("...Parts"),
    "stock.ts": query("...Stock"),
    "sales.ts": query("...Missing"),
    "parts.ts": parts("fragment Parts on Order { id ...Inner }"),
    "inner.ts": parts("fragment Inner on Order { total }"),
    "stockParts.ts": parts("fragment Stock on Order { left }"),
    "plain.ts": "export const plain = 1;\n",
  };
  const QUERIES = ["tag.ts", "order.ts", "stock.ts", "sales.ts"];

  it("gets the fragment, and the one that fragment spreads", () => {
    const document = documentIn(projectOf(FILES, QUERIES), "order.ts");

    expect(document).toContain("fragment Parts on Order");
    expect(document).toContain("total");
  });

  it("opens every file once for all the queries of a run", () => {
    const project = projectOf(FILES, QUERIES);
    const reads = readsOf(project);

    expect(documentIn(project, "order.ts")).toContain("total");
    expect(documentIn(project, "stock.ts")).toContain("left");
    expect(documentIn(project, "sales.ts")).not.toContain("fragment");
    expect(reads.sort()).toEqual([
      "inner.ts",
      "parts.ts",
      "plain.ts",
      "stockParts.ts",
    ]);
  });

  it("opens nothing again after the run loads another file", () => {
    const project = projectOf(FILES, QUERIES);
    documentIn(project, "order.ts");
    project.addSourceFileAtPath("/app/plain.ts");
    const reads = readsOf(project);

    expect(documentIn(project, "stock.ts")).toContain("left");
    expect(reads).toEqual([]);
  });

  it.each([
    ["defines its fragment itself", query("id")],
    ["has a library's tag", query("...Parts", "@apollo/client")],
  ])("opens nothing for a query that %s", (_what, text) => {
    const project = projectOf({ ...FILES, "order.ts": text }, QUERIES);
    const reads = readsOf(project);

    documentIn(project, "order.ts");

    expect(reads).toEqual([]);
  });

  // Parsed by itself, the file can't follow its import. Once the run has loaded
  // both files the string is there, and the two readings are no conflict.
  it("leaves out a string the fragment interpolates from another file", () => {
    const project = projectOf(
      {
        ...FILES,
        "fields.ts": 'export const FIELDS = "total";\n',
        "parts.ts": `import { FIELDS } from "./fields";\n${parts("fragment Parts on Order { id ${FIELDS} }")}`,
      },
      QUERIES,
    );

    const alone = documentIn(project, "order.ts");
    expect(alone).toContain("id");
    expect(alone).not.toContain("total");

    project.addSourceFileAtPath("/app/fields.ts");
    project.addSourceFileAtPath("/app/parts.ts");
    expect(documentIn(project, "order.ts")).toContain("total");
  });
});
