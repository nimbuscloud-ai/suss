// Two Apollo services that both have Query.user, each with its own
// schema.graphql and a client, and a web client in a third package. A
// Python service has a schema too, for a server suss has no pack for.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { runSuss, workspace } from "../harness.js";

function write(root: string, file: string, text: string): void {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}

function schemaWith(field: string): string {
  return `type Query {\n  user(id: ID!): User\n}\n\ntype User {\n  id: ID!\n  ${field}: String\n}\n`;
}

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    module: "esnext",
    moduleResolution: "bundler",
    jsx: "react-jsx",
    lib: ["es2022", "dom"],
  },
  include: ["src"],
});

function writeClient(root: string, name: string, fields: string): void {
  const folder = `services/${name}`;
  write(
    root,
    `${folder}/package.json`,
    JSON.stringify({
      name,
      dependencies: {
        "@apollo/client": "3",
        "@apollo/server": "4",
        graphql: "16",
      },
    }),
  );
  write(root, `${folder}/tsconfig.json`, TSCONFIG);
  write(
    root,
    `${folder}/src/client.tsx`,
    [
      'import { gql, useQuery } from "@apollo/client";',
      `const USER = gql\`query From_${name} { user(id: "1") { id ${fields} } }\`;`,
      `export function From_${name}() {`,
      "  const { data } = useQuery(USER);",
      "  return data?.user?.id ?? null;",
      "}",
      "",
    ].join("\n"),
  );
}

/** The server reads its schema from the file, so the resolver alone doesn't say what `User` has. */
function writeService(root: string, name: string, field: string): void {
  write(root, `services/${name}/schema.graphql`, schemaWith(field));
  write(
    root,
    `services/${name}/src/server.ts`,
    [
      'import { readFileSync } from "node:fs";',
      'import { ApolloServer } from "@apollo/server";',
      'const typeDefs = readFileSync("schema.graphql", "utf8");',
      "export const server = new ApolloServer({",
      "  typeDefs,",
      `  resolvers: { Query: { user: () => ({ id: "1", ${field}: "x" }) } },`,
      "});",
      "",
    ].join("\n"),
  );
}

function writeProject(root: string): void {
  write(
    root,
    "package.json",
    '{"name":"root","private":true,"workspaces":["services/*"]}',
  );
  writeClient(root, "accounts", "name");
  writeService(root, "accounts", "name");
  writeClient(root, "monitor", "uptime removed");
  writeService(root, "monitor", "uptime");
  writeClient(root, "web", "name absent");

  write(
    root,
    "services/reports/requirements.txt",
    "fastapi\nstrawberry-graphql\n",
  );
  write(root, "services/reports/schema.graphql", schemaWith("rows"));
  write(
    root,
    "services/reports/main.py",
    [
      "import strawberry",
      "from fastapi import FastAPI",
      "from strawberry.fastapi import GraphQLRouter",
      "",
      "",
      "@strawberry.type",
      "class User:",
      "    id: strawberry.ID",
      "    rows: str",
      "",
      "",
      "@strawberry.type",
      "class Query:",
      "    @strawberry.field",
      "    def user(self, id: strawberry.ID) -> User:",
      '        return User(id=id, rows="1")',
      "",
      "",
      "app = FastAPI()",
      'app.include_router(GraphQLRouter(strawberry.Schema(query=Query)), prefix="/graphql")',
      "",
      "",
      '@app.get("/health")',
      "def health():",
      '    return {"ok": True}',
      "",
    ].join("\n"),
  );
}

interface Report {
  findings: Array<{
    kind: string;
    severity: string;
    provider: { summary: string };
    consumer: { summary: string };
  }>;
  pairs: Array<{ provider: string; consumer: string }>;
}

describe("GraphQL services that each have the same root field", () => {
  const project = path.join(workspace("schema-per-service"), "shop");
  let report: Report;

  beforeAll(() => {
    writeProject(project);
    execFileSync("git", ["init", "--quiet"], { cwd: project });
    const run = runSuss(["check", "--json"], { cwd: project });
    expect(run.status, run.stderr).toBe(1);
    report = JSON.parse(run.stdout) as Report;
  });

  function findingsOf(client: string): string[] {
    return report.findings
      .filter(({ consumer }) => consumer.summary.endsWith(`From_${client}`))
      .map(
        ({ severity, kind, provider }) =>
          `${severity} ${kind === "boundaryFieldUnknown" ? provider.summary : kind}`,
      )
      .sort();
  }

  it("compares a client with the schema of its own service", () => {
    expect(findingsOf("accounts")).toEqual([]);
    expect(
      report.pairs
        .filter(({ consumer }) => consumer.endsWith("From_accounts"))
        .map(({ provider }) => provider)
        .sort(),
    ).toEqual([
      "accounts::src/server.ts::Query.user",
      "services/accounts/schema.graphql:Query.user::Query.user",
    ]);
  });

  it("still reports a field that service doesn't have", () => {
    expect(findingsOf("monitor")).toEqual(["error User.removed (undeclared)"]);
  });

  it("reports only the field that neither service has to a client outside both", () => {
    expect(findingsOf("web")).toEqual([
      "error User.absent (undeclared)",
      "warning ambiguousProvider",
    ]);
  });
});
