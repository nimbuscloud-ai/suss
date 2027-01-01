import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "graphql";
import { describe, expect, it } from "vitest";

import { readGraphqlMetadata } from "@suss/behavioral-ir";

import {
  graphqlDocumentFilesToSummaries,
  graphqlDocumentsPathToSummaries,
  graphqlDocumentsToSummaries,
} from "./documents.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(
  here,
  "../../../../fixtures/graphql-documents",
);

function byName(
  summaries: BehavioralSummary[],
  name: string,
): BehavioralSummary {
  const found = summaries.find((s) => s.identity.name === name);
  if (found === undefined) {
    throw new Error(`no summary named ${name}`);
  }
  return found;
}

function documentOf(summary: BehavioralSummary | undefined): string {
  const document = summary && readGraphqlMetadata(summary)?.document;
  if (typeof document !== "string") {
    throw new Error("summary has no metadata.graphql.document");
  }
  return document;
}

function unresolvedFragmentsOf(
  summary: BehavioralSummary | undefined,
): string[] {
  return (summary && readGraphqlMetadata(summary)?.unresolvedFragments) ?? [];
}

describe("graphqlDocumentsToSummaries", () => {
  it("emits one client summary per operation with a graphql-operation binding", () => {
    const summaries = graphqlDocumentsToSummaries([
      {
        path: "ops.graphql",
        text: `
          query GetUser($id: ID!) { user(id: $id) { name } }
          mutation DeleteUser($id: ID!) { deleteUser(id: $id) }
        `,
      },
    ]);
    expect(summaries).toHaveLength(2);
    expect(summaries.every((s) => s.kind === "client")).toBe(true);

    const query = byName(summaries, "GetUser");
    expect(query.identity.boundaryBinding?.semantics).toEqual({
      name: "graphql-operation",
      operationType: "query",
      operationName: "GetUser",
    });
    expect(query.confidence).toEqual({ source: "declared", level: "high" });

    const mutation = byName(summaries, "DeleteUser");
    expect(mutation.identity.boundaryBinding?.semantics).toMatchObject({
      operationType: "mutation",
    });
    expect(query.location.range).toEqual({ start: 2, end: 2 });
    expect(mutation.location.range).toEqual({ start: 3, end: 3 });
  });

  it("turns variable definitions into role-variable inputs with shapes", () => {
    const summaries = graphqlDocumentsToSummaries([
      {
        path: "ops.graphql",
        text: `query Search($term: String!, $limit: Int, $tags: [String!]) {
          search(term: $term, limit: $limit, tags: $tags) { id }
        }`,
      },
    ]);
    expect(summaries[0]?.inputs).toEqual([
      {
        type: "parameter",
        name: "term",
        position: 0,
        role: "variable",
        shape: { type: "text" },
      },
      {
        type: "parameter",
        name: "limit",
        position: 1,
        role: "variable",
        shape: { type: "number" },
      },
      {
        type: "parameter",
        name: "tags",
        position: 2,
        role: "variable",
        shape: { type: "array", items: { type: "text" } },
      },
    ]);
  });

  it("carries the document at metadata.graphql.document", () => {
    const summaries = graphqlDocumentsToSummaries([
      {
        path: "ops.graphql",
        text: "query Ping { ping }",
      },
    ]);
    expect(documentOf(summaries[0])).toContain("query Ping");
    expect(documentOf(summaries[0])).toContain("ping");
  });

  it("inlines fragment spreads defined in another document", () => {
    const summaries = graphqlDocumentsToSummaries([
      {
        path: "op.graphql",
        text: "query GetUser { user { ...UserFields } }",
      },
      {
        path: "fragment.graphql",
        text: "fragment UserFields on User { id email }",
      },
    ]);
    // The fragment-only document produces no summary of its own.
    expect(summaries).toHaveLength(1);
    expect(documentOf(summaries[0])).toContain("id");
    expect(documentOf(summaries[0])).toContain("email");
    expect(documentOf(summaries[0])).not.toContain("...UserFields");
    expect(summaries[0]?.gaps).toEqual([]);

    const success = summaries[0]?.transitions.find((t) => t.isDefault);
    expect(success?.output).toEqual({
      type: "return",
      value: {
        type: "record",
        properties: {
          user: {
            type: "record",
            properties: {
              id: { type: "unknown" },
              email: { type: "unknown" },
            },
          },
        },
      },
    });
  });

  it("resolves nested fragment spreads transitively", () => {
    const summaries = graphqlDocumentsToSummaries([
      {
        path: "op.graphql",
        text: "query Q { user { ...A } }",
      },
      {
        path: "fragments.graphql",
        text: `
          fragment A on User { id ...B }
          fragment B on User { email }
        `,
      },
    ]);
    expect(documentOf(summaries[0])).toContain("email");
    expect(summaries[0]?.gaps).toEqual([]);
  });

  it("records an unresolvable fragment spread as a gap, not a crash", () => {
    const summaries = graphqlDocumentsToSummaries([
      {
        path: "op.graphql",
        text: "query Q { user { id ...Elsewhere } }",
      },
    ]);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.gaps).toHaveLength(1);
    expect(summaries[0]?.gaps[0]?.type).toBe("unreadOutcome");
    expect(summaries[0]?.gaps[0]?.description).toContain("Elsewhere");
    expect(unresolvedFragmentsOf(summaries[0])).toEqual(["Elsewhere"]);
  });

  it("keeps an unresolvable spread in the document so it still parses", () => {
    const summaries = graphqlDocumentsToSummaries([
      { path: "op.graphql", text: "query Q { ...Missing }" },
    ]);
    const document = documentOf(summaries[0]);
    expect(() => parse(document)).not.toThrow();
    expect(document).toContain("...Missing");
    expect(summaries[0]?.gaps).toHaveLength(1);
  });

  it("keeps a field composite when all of its selections are unresolvable", () => {
    const summaries = graphqlDocumentsToSummaries([
      { path: "op.graphql", text: "query Q { user { ...Missing } }" },
    ]);
    const document = documentOf(summaries[0]);
    const reparsed = parse(document);
    expect(document).toContain("...Missing");
    // The point of reparsing: `user` must still be a field with a
    // selection set, not a leaf.
    const operation = reparsed.definitions[0];
    if (operation?.kind !== "OperationDefinition") {
      throw new Error("expected an operation definition");
    }
    const user = operation.selectionSet.selections[0];
    if (user?.kind !== "Field") {
      throw new Error("expected a field");
    }
    expect(user.selectionSet).toBeDefined();
  });

  it("survives a fragment cycle without looping", () => {
    const summaries = graphqlDocumentsToSummaries([
      {
        path: "op.graphql",
        text: `
          query Q { user { ...A } }
          fragment A on User { id ...B }
          fragment B on User { ...A email }
        `,
      },
    ]);
    expect(summaries).toHaveLength(1);
    expect(documentOf(summaries[0])).toContain("email");
  });

  it("merges overlapping selections instead of overwriting them", () => {
    const summaries = graphqlDocumentsToSummaries([
      {
        path: "op.graphql",
        text: `query Q { user { id } ...F }
               fragment F on Query { user { email } }`,
      },
    ]);
    const success = summaries[0]?.transitions.find((t) => t.isDefault);
    expect(success?.output).toEqual({
      type: "return",
      value: {
        type: "record",
        properties: {
          user: {
            type: "record",
            properties: {
              id: { type: "unknown" },
              email: { type: "unknown" },
            },
          },
        },
      },
    });
  });

  it("leaves a cyclic spread in place and records it as a gap", () => {
    const summaries = graphqlDocumentsToSummaries([
      {
        path: "op.graphql",
        text: `query Q { ...A }
               fragment A on Query { user { id } ...A }`,
      },
    ]);
    const document = documentOf(summaries[0]);
    expect(() => parse(document)).not.toThrow();
    expect(document).toContain("id");
    expect(summaries[0]?.gaps).toHaveLength(1);
    expect(summaries[0]?.gaps[0]?.description).toContain("cycle");
  });

  it("records a gap when one fragment name has competing definitions", () => {
    const summaries = graphqlDocumentsToSummaries([
      { path: "op.graphql", text: "query Q { user { ...F } }" },
      { path: "f1.graphql", text: "fragment F on User { id }" },
      { path: "f2.graphql", text: "fragment F on User { email }" },
    ]);
    // First definition in read order wins, so the reading is
    // repeatable, and the summary says the choice was ambiguous.
    expect(documentOf(summaries[0])).toContain("id");
    expect(summaries[0]?.gaps).toHaveLength(1);
    expect(summaries[0]?.gaps[0]?.description).toContain("f2.graphql");
  });

  it("names an anonymous operation after its file", () => {
    const summaries = graphqlDocumentsToSummaries([
      { path: "/some/dir/shop.graphql", text: "{ shop { name } }" },
    ]);
    expect(summaries[0]?.identity.name).toBe("/some/dir/shop.graphql:query");
    const semantics = summaries[0]?.identity.boundaryBinding?.semantics;
    expect(semantics).toEqual({
      name: "graphql-operation",
      operationType: "query",
    });
  });

  it("distinguishes anonymous operations in same-named files", () => {
    const summaries = graphqlDocumentsToSummaries([
      { path: "/dir1/ops.graphql", text: "{ a }" },
      { path: "/dir2/ops.graphql", text: "{ b }" },
    ]);
    expect(summaries.map((s) => s.identity.name)).toEqual([
      "/dir1/ops.graphql:query",
      "/dir2/ops.graphql:query",
    ]);
    const ids = summaries.flatMap((s) => s.transitions.map((t) => t.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("numbers repeated anonymous operations in one file", () => {
    const summaries = graphqlDocumentsToSummaries([
      { path: "ops.graphql", text: "{ a } { b }" },
    ]);
    expect(summaries.map((s) => s.identity.name)).toEqual([
      "ops.graphql:query",
      "ops.graphql:query#2",
    ]);
  });

  it("keeps inline fragments and merges their fields into the response shape", () => {
    const summaries = graphqlDocumentsToSummaries([
      {
        path: "op.graphql",
        text: `query Q {
          node { id ... on Product { name } }
        }`,
      },
    ]);
    const success = summaries[0]?.transitions.find((t) => t.isDefault);
    expect(success?.output).toEqual({
      type: "return",
      value: {
        type: "record",
        properties: {
          node: {
            type: "record",
            properties: {
              id: { type: "unknown" },
              name: { type: "unknown" },
            },
          },
        },
      },
    });
    expect(documentOf(summaries[0])).toContain("... on Product");
  });

  it("skips a document that does not parse and keeps the rest", () => {
    const summaries = graphqlDocumentsToSummaries([
      { path: "bad.graphql", text: "query {" },
      { path: "good.graphql", text: "query Ok { ok }" },
    ]);
    expect(summaries.map((s) => s.identity.name)).toEqual(["Ok"]);
  });
});

describe("graphqlDocumentsPathToSummaries", () => {
  it("walks a directory for .graphql and .gql files", () => {
    const summaries = graphqlDocumentsPathToSummaries(fixturesDir);
    const names = summaries.map((s) => s.identity.name).sort();
    expect(names).toEqual([
      "AccountUpdate",
      "CheckoutFind",
      "ProductList",
      "anonymous.graphql:query",
      "nested/anonymous.graphql:query",
    ]);
  });

  it("resolves fragments across files in the directory", () => {
    const summaries = graphqlDocumentsPathToSummaries(fixturesDir);
    const productList = summaries.find(
      (s) => s.identity.name === "ProductList",
    );
    // ProductListItem spreads PriceRange; both live in a separate
    // fragment-only file and both end up inlined.
    expect(documentOf(productList)).toContain("amount");
    expect(productList?.gaps).toEqual([]);

    const checkoutFind = summaries.find(
      (s) => s.identity.name === "CheckoutFind",
    );
    expect(checkoutFind?.gaps).toHaveLength(1);
    expect(checkoutFind?.gaps[0]?.description).toContain("CheckoutDetails");
  });

  it("accepts a single file path", () => {
    const file = path.join(fixturesDir, "accountUpdate.gql");
    const summaries = graphqlDocumentsPathToSummaries(file);
    expect(summaries.map((s) => s.identity.name)).toEqual(["AccountUpdate"]);
  });

  it("names an anonymous operation by its path under the walked root", () => {
    const summaries = graphqlDocumentsPathToSummaries(
      path.join(fixturesDir, "nested", "anonymous.graphql"),
    );
    expect(summaries.map((s) => s.identity.name)).toEqual([
      "anonymous.graphql:query",
    ]);
  });

  it("throws a readable error for a missing path", () => {
    const missing = path.join(fixturesDir, "does-not-exist");
    expect(() => graphqlDocumentsPathToSummaries(missing)).toThrow(
      /No GraphQL documents found/,
    );
  });

  it.skipIf(process.getuid?.() === 0)(
    "reads the rest of a directory with a folder in it that suss can't list",
    () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-documents-"));
      const shut = path.join(dir, "shut");
      fs.mkdirSync(shut);
      fs.writeFileSync(path.join(dir, "shop.graphql"), "query Shop { name }");
      fs.chmodSync(shut, 0o000);
      const notListed: string[] = [];

      try {
        const summaries = graphqlDocumentsPathToSummaries(dir, {
          onFolderNotListed: (folder) => notListed.push(folder),
        });

        expect(summaries.map((s) => s.identity.name)).toEqual(["Shop"]);
        expect(graphqlDocumentsPathToSummaries(dir)).toEqual(summaries);
        expect(notListed).toEqual([shut]);
      } finally {
        fs.chmodSync(shut, 0o755);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("records each file's path from the project root it is given", () => {
    const summaries = graphqlDocumentsPathToSummaries(fixturesDir, {
      projectRoot: path.dirname(fixturesDir),
    });
    expect(byName(summaries, "AccountUpdate").location.file).toBe(
      "graphql-documents/accountUpdate.gql",
    );
    expect(
      byName(summaries, "nested/anonymous.graphql:query").location.file,
    ).toBe("graphql-documents/nested/anonymous.graphql");
  });
});

describe("graphqlDocumentFilesToSummaries", () => {
  it("names an anonymous operation by its whole path when no directory was walked", () => {
    const file = path.join(fixturesDir, "anonymous.graphql");
    const summaries = graphqlDocumentFilesToSummaries([file], {
      projectRoot: fixturesDir,
    });
    expect(summaries.map((s) => s.identity.name)).toEqual([
      "anonymous.graphql:query",
    ]);
    expect(summaries[0]?.location.file).toBe("anonymous.graphql");
  });
});
