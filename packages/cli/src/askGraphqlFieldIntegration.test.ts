/**
 * `suss ask` about a GraphQL field served by a graphql-ruby type, queried
 * by a React component through Apollo, with the schema dumped beside
 * both. `check` pairs the component's query with the field by reading
 * the query's document, and `ask` has to find the same caller.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runCli } from "./run.js";

const FIXTURE = path.resolve(
  __dirname,
  "../../../fixtures/supervisor-listings",
);

let work: string;
let summaries: string;

async function quietly(
  args: string[],
  cwd = process.cwd(),
): Promise<{ exit: number; stdout: string }> {
  const out: string[] = [];
  const writeOut = process.stdout.write.bind(process.stdout);
  const writeErr = process.stderr.write.bind(process.stderr);
  const origCwd = process.cwd();
  process.stdout.write = ((chunk: string) => {
    out.push(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  process.chdir(cwd);
  try {
    const exit = await runCli(args);
    return { exit, stdout: out.join("") };
  } finally {
    process.chdir(origCwd);
    process.stdout.write = writeOut;
    process.stderr.write = writeErr;
  }
}

interface AskAnswer {
  found: boolean;
  headline: string;
  items: Array<{ unit?: string; via?: string; boundary?: string }>;
  needs: string[];
}

const LISTING_CARD =
  "listings-app::web/listings/ListingCard.tsx::ListingCard.ListingCard";

async function ask(question: string): Promise<AskAnswer> {
  const run = await quietly(["ask", question, "--dir", summaries, "--json"]);
  return JSON.parse(run.stdout) as AskAnswer;
}

beforeAll(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "suss-ask-graphql-"));
  const project = path.join(work, "listings-app");
  fs.cpSync(FIXTURE, project, { recursive: true });
  summaries = path.join(work, "summaries");
  const run = await quietly(["extract", "--out-dir", summaries], project);
  expect(run.exit).toBe(0);
}, 120_000);

afterAll(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

describe("ask about a GraphQL field that a client query selects", () => {
  it("lists the query check pairs with the field as calling it", async () => {
    const answer = await ask("what calls gql:Query.listing");
    expect(answer.found).toBe(true);
    expect(answer.items).toEqual([
      expect.objectContaining({
        unit: LISTING_CARD,
        via: "query ListingCard",
      }),
    ]);
  });

  it("finds the component whose query selects the field as reaching it", async () => {
    const answer = await ask("what reaches gql:Query.listing");
    expect(answer.found).toBe(true);
    expect(answer.items).toEqual([
      expect.objectContaining({
        boundary: "function-call:react",
        unit: "listings-app::web/listings/ListingCard.tsx::ListingCard",
      }),
    ]);
  });

  it("lists the field's clients for the resolver's name, and says the schema declares the field too", async () => {
    const answer = await ask("what calls Query.listing");
    expect(answer.found).toBe(true);
    expect(answer.headline).toBe("1 unit calls gql:Query.listing:");
    expect(answer.items).toEqual([
      expect.objectContaining({
        unit: LISTING_CARD,
        via: "query ListingCard",
      }),
    ]);
    expect(answer.needs).toEqual([
      "gql:Query.listing is provided by app/graphql/types/query_type.rb::Query.listing#gql:Query.listing, schema.graphql:Query.listing::Query.listing.",
    ]);
  });

  it("gives the same callers for the bare field name, which other boundaries share a word with, and for the resolver's id", async () => {
    const byField = await ask("what calls gql:Query.listing");

    for (const spelled of [
      "listing",
      "app/graphql/types/query_type.rb::Query.listing#gql:Query.listing",
    ]) {
      const answer = await ask(`what calls ${spelled}`);
      expect(answer.headline).toBe("1 unit calls gql:Query.listing:");
      expect(answer.items).toEqual(byField.items);
    }
  });
});

/** A NestJS resolver whose method name is not the type's name, with its schema and an Apollo hook that queries it. */
const NESTJS_PROJECT: Record<string, string> = {
  "package.json": JSON.stringify({
    name: "members-app",
    private: true,
    dependencies: {
      "@apollo/client": "^3.10.0",
      "@nestjs/graphql": "^12.0.0",
      react: "^18.3.0",
    },
  }),
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      jsx: "react-jsx",
      experimentalDecorators: true,
      strict: true,
    },
    include: ["src"],
  }),
  "suss.json": JSON.stringify({
    version: 1,
    read: [
      {
        kind: "extract",
        language: "typescript",
        project: "tsconfig.json",
        packs: ["nestjs-graphql", "apollo-client", "react"],
      },
      { kind: "contract", from: "graphql", file: "schema.graphql" },
    ],
  }),
  "schema.graphql":
    "type Member {\n  id: ID!\n  name: String!\n}\n\ntype Query {\n  member(id: ID!): Member\n}\n",
  "src/member.resolver.ts": [
    'import { Args, Query, Resolver } from "@nestjs/graphql";',
    "",
    "interface Member {",
    "  id: string;",
    "  name: string;",
    "}",
    "",
    "declare const members: { find(id: string): Promise<Member | null> };",
    "",
    "@Resolver()",
    "export class MemberResolver {",
    "  @Query(() => Object, { nullable: true })",
    '  async member(@Args("id") id: string) {',
    "    return members.find(id);",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/MemberCard.tsx": [
    'import { gql, useQuery } from "@apollo/client";',
    "",
    "const MEMBER_CARD = gql`",
    "  query MemberCard($id: ID!) {",
    "    member(id: $id) {",
    "      id",
    "      name",
    "    }",
    "  }",
    "`;",
    "",
    "export function MemberCard({ id }: { id: string }) {",
    "  const { data } = useQuery(MEMBER_CARD, { variables: { id } });",
    "  return <p>{data?.member?.name}</p>;",
    "}",
    "",
  ].join("\n"),
};

describe("ask about a GraphQL field a NestJS resolver serves", () => {
  let members: string;

  beforeAll(async () => {
    const project = path.join(work, "members-app");
    for (const [file, text] of Object.entries(NESTJS_PROJECT)) {
      fs.mkdirSync(path.dirname(path.join(project, file)), {
        recursive: true,
      });
      fs.writeFileSync(path.join(project, file), text);
    }
    members = path.join(work, "summaries-members");
    const run = await quietly(["extract", "--out-dir", members], project);
    expect(run.exit).toBe(0);
  }, 120_000);

  it("lists the field's clients for the resolver method and for the schema entry's name", async () => {
    for (const spelled of ["MemberResolver.member", "Query.member"]) {
      const run = await quietly([
        "ask",
        `what calls ${spelled}`,
        "--dir",
        members,
        "--json",
      ]);
      const answer = JSON.parse(run.stdout) as AskAnswer;

      expect(answer.headline).toBe("1 unit calls gql:Query.member:");
      expect(answer.items).toEqual([
        expect.objectContaining({ via: "query MemberCard" }),
      ]);
    }
  });
});

describe("ask about a GraphQL field with no schema file beside the resolver", () => {
  let bare: string;

  beforeAll(async () => {
    const project = path.join(work, "listings-no-schema");
    fs.cpSync(FIXTURE, project, { recursive: true });
    fs.rmSync(path.join(project, "schema.graphql"));
    const config = JSON.parse(
      fs.readFileSync(path.join(project, "suss.json"), "utf8"),
    ) as { read: Array<{ kind: string }> };
    config.read = config.read.filter((read) => read.kind !== "contract");
    fs.writeFileSync(path.join(project, "suss.json"), JSON.stringify(config));
    bare = path.join(work, "summaries-no-schema");
    const run = await quietly(["extract", "--out-dir", bare], project);
    expect(run.exit).toBe(0);
  }, 120_000);

  it("lists the field's clients for the resolver's name", async () => {
    const run = await quietly([
      "ask",
      "what calls Query.listing",
      "--dir",
      bare,
      "--json",
    ]);
    const answer = JSON.parse(run.stdout) as AskAnswer;

    expect(answer.headline).toBe("1 unit calls gql:Query.listing:");
    expect(answer.items).toEqual([
      expect.objectContaining({ via: "query ListingCard" }),
    ]);
  });
});
