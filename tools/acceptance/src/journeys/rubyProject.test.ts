import path from "node:path";

import { describe, expect, it } from "vitest";

import { copyOfFixture, runSuss, writePackConfig } from "../harness.js";

const DECLARED_FIELDS = [
  "gql:Query.campaign",
  "gql:Mutation.campaignUpdate",
  "gql:Campaign.id",
  "gql:Campaign.name",
  "gql:Campaign.budget",
  "gql:Organizer.id",
  "gql:Organizer.email",
  "gql:Organizer.displayName",
  "gql:Organizer.phone",
  "gql:Organizer.status",
  "gql:Organizer.campaigns",
];

/** The methods the walk reaches from those fields: the loader's source, and what its fetch calls. */
const REACHED_METHODS = ["fetch", "active_ids"];

describe("read a graphql-ruby schema", () => {
  const project = copyOfFixture("ruby-graphql");
  const summariesFile = path.join(project, "summaries", "code.json");

  it("says what it needs before it reads anything", () => {
    const extract = runSuss(["extract", "-f", "graphql-ruby"], {
      cwd: project,
    });

    expect(extract.status).toBe(1);
    expect(extract.output).toContain(
      'no-config  graphql-ruby  doesn\'t read anything until root is set, for example {"root":"app/graphql"}',
    );
    expect(extract.output).toContain("-f graphql-ruby=<config.json>");
    expect(extract.output).not.toContain("    at ");
  });

  it("finds every wired field once it has the directory", () => {
    const config = writePackConfig(project, "graphql-ruby", {
      root: "app/graphql",
    });

    const extract = runSuss(
      [
        "extract",
        "--lang",
        "ruby",
        "-f",
        `graphql-ruby=${path.basename(config)}`,
        "-o",
        "summaries/code.json",
      ],
      { cwd: project },
    );
    expect(extract.status, extract.stderr).toBe(0);

    const inspect = runSuss(["inspect", summariesFile]);
    expect(inspect.status, inspect.stderr).toBe(0);
    for (const field of [...DECLARED_FIELDS, ...REACHED_METHODS]) {
      expect(inspect.stdout).toContain(field);
    }
    expect(inspect.stdout).toContain("13 summaries.");
  });

  it("says which line each field is on, so a person can go there", () => {
    const inspect = runSuss(["inspect", summariesFile]);

    expect(inspect.stdout).toContain(
      "gql:Campaign.id  (graphql-ruby resolver | line 2",
    );
    expect(inspect.stdout).toContain(
      "gql:Campaign.name  (graphql-ruby resolver | line 3",
    );
    expect(inspect.stdout).toContain(
      "gql:Campaign.budget  (graphql-ruby resolver | line 4",
    );
    // A field wired to a resolver class is filed at the class's resolve method.
    expect(inspect.stdout).toContain(
      "gql:Query.campaign  (graphql-ruby resolver | line 6",
    );
  });

  it("names the file each field came from, relative to the directory it was pointed at", () => {
    const inspect = runSuss(["inspect", summariesFile]);

    expect(inspect.stdout).toContain("app/graphql/queries/campaign_query.rb");
    expect(inspect.stdout).toContain("app/graphql/types/campaign_type.rb");
    expect(inspect.stdout).not.toContain(project);
  });
});
