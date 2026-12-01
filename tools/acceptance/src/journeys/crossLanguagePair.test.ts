import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { fixture, runSuss, workspace } from "../harness.js";

describe("pair a TypeScript client against a Python provider", () => {
  const summaries = workspace("cross-language");

  beforeAll(() => {
    const provider = runSuss([
      "extract",
      "--dir",
      fixture("python-fastapi"),
      "-f",
      "fastapi",
      "-o",
      path.join(summaries, "shop.json"),
    ]);
    expect(provider.status, provider.stderr).toBe(0);

    const consumer = runSuss([
      "extract",
      "--dir",
      fixture("fetch"),
      "-f",
      "fetch",
      "-o",
      path.join(summaries, "web.json"),
    ]);
    expect(consumer.status, consumer.stderr).toBe(0);
  });

  it("pairs the two sides on the boundary they share", () => {
    const check = runSuss(["check", "--dir", summaries, "--all"]);

    expect(check.stdout).toContain(
      "  GET /health\n    shop/main.py::health <-> web-client::consumer.ts::getHealth",
    );
  });

  it("says which routes have nobody on the other side", () => {
    const check = runSuss(["check", "--dir", summaries, "--all"]);

    expect(check.stdout).toContain(
      "Providers without a client to compare against",
    );
    expect(check.stdout).toContain("POST /orders");
    expect(check.stdout).toContain(
      "Clients without a provider to compare against",
    );
    expect(check.stdout).toContain("GET /users/{id}");
  });

  it("reports the branch the client handles and the provider never sends", () => {
    const check = runSuss(["check", "--dir", summaries, "--all"]);

    expect(check.stdout).toContain("deadConsumerBranch");
    expect(check.stdout).toContain(
      "Consumer expects status 503 but provider never produces it",
    );
    expect(check.stdout).toContain("shop/main.py::health");
    expect(check.stdout).toContain("consumer.ts::getHealth");
  });

  it("exits zero, because nothing here is an error", () => {
    const check = runSuss(["check", "--dir", summaries]);

    expect(check.status).toBe(0);
    // The 503 branch shows on two of the client's paths, and one finding
    // lists both.
    expect(check.stdout).toContain("0 error, 1 warning");
  });

  it("fails the run when the same findings are gated harder", () => {
    const check = runSuss([
      "check",
      "--dir",
      summaries,
      "--fail-on",
      "warning",
    ]);

    expect(check.status).toBe(1);
  });

  it("says how many boundaries paired and counts the unpaired routes on a plain run", () => {
    const check = runSuss(["check", "--dir", summaries]);

    expect(check.stdout).toMatch(/^Compared 1 of \d+ boundaries\./);
    expect(check.stdout).toContain("--all to list them");
    expect(check.stdout).not.toContain("POST /orders");
  });

  it("writes the warnings out on a plain run", () => {
    const check = runSuss(["check", "--dir", summaries]);

    expect(check.stdout).toContain("[WARNING] deadConsumerBranch");
    expect(check.stdout).not.toContain("Not shown:");
  });
});
