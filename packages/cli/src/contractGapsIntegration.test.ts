/**
 * A ts-rest router whose handlers call a `db` the project declares
 * without implementing, checked against a fetch client. Each handler
 * gets a gap for that call. Only a status the contract declares and the
 * handler never sends breaks the contract.
 */

import fs from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { parseSummaries } from "@suss/behavioral-ir";
import { checkAll } from "@suss/checker";

import { fixtureCopier } from "./__fixtures__/missingRoute.js";
import { quietly } from "./__fixtures__/quietly.js";

import type { BehavioralSummary, Finding } from "@suss/behavioral-ir";

const CLIENT = `export async function loadUser(id: string) {
  const res = await fetch(\`/users/\${id}\`);
  if (!res.ok) {
    return null;
  }
  return res.json();
}

export async function addUser(name: string, email: string) {
  const res = await fetch("/users", {
    method: "POST",
    body: JSON.stringify({ name, email }),
  });
  if (!res.ok) {
    return null;
  }
  return res.json();
}
`;

const copied = fixtureCopier("suss-contract-gaps-");

describe("a ts-rest handler that makes a call suss can't follow", () => {
  let summaries: BehavioralSummary[];
  let findings: Finding[];

  beforeAll(async () => {
    const app = copied("ts-rest", "app");
    fs.writeFileSync(path.join(app, "client.ts"), CLIENT);
    fs.writeFileSync(
      path.join(app, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          lib: ["ES2022", "DOM"],
          strict: true,
        },
        include: ["*.ts"],
      }),
    );
    const out = path.join(app, "summaries.json");
    await quietly([
      ...["extract", "-p", path.join(app, "tsconfig.json")],
      ...["-f", "ts-rest", "-f", "fetch", "--no-cache", "-o", out],
    ]);
    summaries = parseSummaries(JSON.parse(fs.readFileSync(out, "utf-8")));
    findings = checkAll(summaries).findings;
  }, 90_000);

  const gapsOf = (name: string) =>
    summaries
      .find((summary) => summary.identity.name === name)
      ?.gaps.map((gap) => gap.type);

  const violationsAt = (name: string) =>
    findings
      .filter(
        (finding) =>
          finding.kind === "providerContractViolation" &&
          finding.provider.summary.endsWith(name),
      )
      .map((finding) => [finding.severity, finding.description]);

  it("doesn't break its contract by making the call", () => {
    expect(gapsOf("createUser")).toEqual(["unfollowedCall"]);
    expect(violationsAt("createUser")).toEqual([]);
  });

  it("still breaks its contract when it never sends a declared status", () => {
    expect(gapsOf("getUser")).toEqual(["unhandledCase", "unfollowedCall"]);
    expect(violationsAt("getUser")).toEqual([
      ["error", "Declared response 500 is never produced by the handler"],
    ]);
  });
});
