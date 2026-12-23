import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { copyOfFixture, runSuss } from "../harness.js";

/**
 * A developer runs `suss check` in the project with no summaries of their
 * own, pastes the rule it prints under a finding into `.sussignore.yml`,
 * and runs the same command again. The first run reads the project into a
 * temporary folder, so the second has to find the file from the project.
 */

const CHECK = ["check", "--fail-on", "warning"];
const HINT = "to silence this one, add to the rules in .sussignore.yml:";
const REASON = "the sales team calls the customer";

/** The lines of the rule printed under the only finding, as they were printed. */
function printedRule(report: string): string {
  const [, afterHint] = report.split(`${HINT}\n`);
  const rule = /^(?: {4}.*\n)+/.exec(afterHint ?? "");
  expect(rule, report).not.toBeNull();
  return rule?.[0] ?? "";
}

describe("accepting a finding from a bare check", () => {
  it("passes the next run once the printed rule is in .sussignore.yml", () => {
    const project = copyOfFixture("supervisor-orders", "accept-a-finding");
    const route = path.join(project, "src/orders/create.ts");
    const insert = "  const created = await orders.insert({ sku, quantity });";
    const before = fs.readFileSync(route, "utf8");
    expect(before).toContain(insert);
    fs.writeFileSync(
      route,
      before.replace(
        insert,
        `  if (await orders.findOpen(sku)) {\n    res.status(409).json({ error: "open" });\n    return;\n  }\n${insert}`,
      ),
    );

    const first = runSuss(CHECK, { cwd: project });
    expect(first.status, first.output).toBe(1);
    expect(first.stdout).toContain("[WARNING] unhandledProviderCase");

    const rule = printedRule(first.stdout);
    expect(rule).toContain("reason: TODO");
    fs.writeFileSync(
      path.join(project, ".sussignore.yml"),
      `version: 1\nrules:\n${rule.replace(/reason: TODO.*/, `reason: ${REASON}`)}`,
    );

    const second = runSuss(CHECK, { cwd: project });
    expect(second.status, second.output).toBe(0);
    expect(second.stdout).toContain(
      "[WARNING, suppressed] unhandledProviderCase",
    );
    expect(second.stdout).toContain(`suppressed (mark): ${REASON}`);
    expect(second.stdout).not.toContain(HINT);
  });
});
