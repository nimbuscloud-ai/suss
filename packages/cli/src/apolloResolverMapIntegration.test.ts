/**
 * An Apollo server whose resolvers come from more than one place, and a
 * React client that queries it. A field is reported as unknown only when
 * suss read every resolver the server has.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runCli } from "./run.js";

const SERVER = (spread: string) => `
import { ApolloServer } from "@apollo/server";
import { fields } from "museum-fields";
import { deskQueries } from "./desk";

export const server = new ApolloServer({
  resolvers: {
    Query: {
      exhibits: () => [],
      ...${spread},
    },
  },
});
`;

const DESK = `
export function deskQueries() {
  return {
    deskHours: () => "9 to 5",
  };
}
`;

const CLIENT = `
import { gql, useQuery } from "@apollo/client";

const DESK_HOURS = gql\`
  query DeskHours {
    deskHours
    deskSlots
  }
\`;

export function DeskHours() {
  const { data } = useQuery(DESK_HOURS);
  return <p>{data?.deskHours}</p>;
}
`;

let project: string;

beforeEach(() => {
  project = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-apollo-map-")),
  );
  fs.mkdirSync(path.join(project, "src"));
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { jsx: "react-jsx" },
      include: ["src"],
    }),
  );
  write("src/desk.ts", DESK);
  write("src/client.tsx", CLIENT);
});

afterEach(() => {
  fs.rmSync(project, { recursive: true, force: true });
});

function write(file: string, text: string): void {
  fs.writeFileSync(path.join(project, file), text);
}

async function suss(...args: string[]): Promise<string> {
  const out: string[] = [];
  const writeOut = process.stdout.write.bind(process.stdout);
  const writeErr = process.stderr.write.bind(process.stderr);
  const cwd = process.cwd();
  process.stdout.write = ((chunk: string) => {
    out.push(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  process.chdir(project);
  try {
    await runCli(args);
    return out.join("");
  } finally {
    process.chdir(cwd);
    process.stdout.write = writeOut;
    process.stderr.write = writeErr;
  }
}

async function extractWith(spread: string): Promise<void> {
  write("src/server.ts", SERVER(spread));
  await suss(
    "extract",
    ...["-f", "apollo", "-f", "apollo-client"],
    ...["-o", "out/code.json"],
  );
}

describe("a field of an Apollo server that isn't written in its map", () => {
  it("is compared when a function in the project returns it", async () => {
    await extractWith("deskQueries()");

    const { findings, unchecked } = JSON.parse(
      await suss("check", "--dir", "out", "--json"),
    );
    expect(findings).toEqual([
      expect.objectContaining({
        kind: "boundaryFieldUnknown",
        description: expect.stringContaining(`"Query.deskSlots"`),
      }),
    ]);
    expect(unchecked.graphqlFields).toEqual([]);
  });

  it("is listed as unchecked when a library may add it", async () => {
    await extractWith("fields");

    const why =
      "suss couldn't read all the Query resolvers at src/server.ts:10, and this may be one of them";
    const hook = `${path.basename(project)}::src/client.tsx::DeskHours.DeskHours`;
    const listed = ["Query.deskHours", "Query.deskSlots"].map(
      (field) => `  ${hook} (${field}): ${why}`,
    );
    expect(await suss("check", "--dir", "out")).toContain(
      [
        "2 GraphQL fields were not checked against their resolvers:",
        ...listed,
      ].join("\n"),
    );
    expect(
      await suss("check", "--dir", "out", "--at", "src/client.tsx"),
    ).toContain(listed.join("\n"));

    const fieldsUncheckedAt = async (at: string) => {
      const report = JSON.parse(
        await suss("check", "--dir", "out", "--at", at, "--json"),
      );
      return report.unchecked.graphqlFields.map(
        ({ field }: { field: string }) => field,
      );
    };
    expect(await fieldsUncheckedAt("src/client.tsx")).toEqual([
      "Query.deskHours",
      "Query.deskSlots",
    ]);
    expect(await fieldsUncheckedAt("gql:Query.exhibits")).toEqual([]);
  });
});
