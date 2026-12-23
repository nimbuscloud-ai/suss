import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { copyOfFixture, runSuss } from "../harness.js";

import type { Finding } from "@suss/behavioral-ir";

/**
 * A FastAPI service whose routes return a response they build on one path
 * and a dict on the other, and a client that reads what the dict sends.
 * The two agree, so a bare check over the project passes. The same check
 * fails once a client reads a field no route sends.
 */
describe("check a FastAPI route that returns a response or a dict", () => {
  const project = copyOfFixture("fastapi-plain-returns");

  const check = () => {
    const { status, stdout, stderr } = runSuss(["check", "--json"], {
      cwd: project,
    });
    const { findings } = JSON.parse(stdout) as { findings: Finding[] };
    const errors = findings
      .filter((finding) => finding.severity === "error")
      .map((finding) => finding.kind);
    return { status, stderr, errors };
  };

  it("passes for a client that reads what the routes send", () => {
    const { status, stderr, errors } = check();

    expect(errors).toEqual([]);
    expect(status, stderr).toBe(0);
  });

  it("fails for a client that reads a field no route sends", () => {
    fs.writeFileSync(
      path.join(project, "nicknames.py"),
      [
        "import httpx",
        "",
        "",
        "def fetch_nickname(name):",
        '    response = httpx.get(f"/users/{name}")',
        '    return response.json()["nickname"]',
        "",
      ].join("\n"),
    );
    const { status, errors } = check();

    expect(errors).toContain("misreadProviderResponse");
    expect(status).toBe(1);
  });
});
