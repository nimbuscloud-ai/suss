/**
 * A path with a value in it that suss can't read, on either side of a
 * check: `/pages${name}` where a route is registered, and
 * `/api/${process.env.AREA}/totals` where a request is made. The value
 * may contain a slash. A call that such a route takes only then is listed
 * under it. A call with such a value of its own is reported at low
 * confidence when it fits a route only then, and at high confidence when
 * it never does, for an Express, a FastAPI and a Rails app alike.
 */

import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  checkReport,
  edit,
  fastapiAndLambda,
  fixtureCopier,
  railsAndWorker,
  typescript,
} from "./__fixtures__/missingRoute.js";

const copyOf = fixtureCopier("suss-unread-path-part-");

type Report = Awaited<ReturnType<typeof checkReport>>;

/** Each call that is listed because of the route it's under, with why. */
const listed = ({ unchecked }: Report): string[][] =>
  unchecked.unreadRoutes.flatMap(({ routes, calls }) =>
    calls.map(({ call }) => [call, ...routes.map(({ reason }) => reason)]),
  );

const HELP_LISTED = [
  "GET /pages/help",
  "suss couldn't read `name` in this route's path, and the value may be empty or contain a slash",
];

/** Each call to a missing route, with its confidence and the reasons for a low one. */
const reported = ({ findings }: Report): Array<Array<string | undefined>> =>
  findings
    .filter(({ kind }) => kind === "restMethodOnUnknownPath")
    .map(({ description, confidence }) => [
      / calls (\S+ \S+),/.exec(description)?.[1],
      confidence?.level,
      ...(confidence?.reasons ?? []),
    ])
    .sort();

/** Why a call is in doubt when it reaches this route only once `AREA` contains a slash. */
const areaMay = (contain: string, route: string) =>
  expect.stringMatching(
    new RegExp(
      `^the deployment sets \`AREA\`, and the value may ${contain}; ${route} at \\S+:\\d+ may serve the call then$`,
    ),
  );

describe("an Express app with values in its paths that suss can't read", () => {
  it("doubts what only fits a value with a slash in it, and reports the rest", async () => {
    const app = copyOf("missing-route-express", "express");
    edit(
      path.join(app, "src", "server.ts"),
      "app.listen(3000);",
      `function addPage(name: string) {
  app.get(\`/pages\${name}\`, (_req, res) => res.json({}));
}
for (const name of (process.env.PAGES ?? "").split(",")) {
  addPage(name);
}
addPage(process.env.LAST_PAGE as string);
app.listen(3000);`,
    );
    fs.appendFileSync(
      path.join(app, "src", "panel.ts"),
      `
const { AREA } = process.env;

export async function loadHelp() {
  return (await fetch("/pages/help")).json();
}

export async function loadPage() {
  return (await fetch("/page")).json();
}

export async function loadArea() {
  return (await fetch(\`/api/\${AREA}/totals\`)).json();
}

export async function loadAreaLines() {
  return (await fetch(\`/api/\${process.env.AREA}/lines\`)).json();
}
`,
    );

    const report = await checkReport(app, [
      { argv: typescript("express", "fetch", "node") },
    ]);

    expect(listed(report)).toContainEqual(HELP_LISTED);
    expect(reported(report)).toEqual([
      ["GET /api/orders/{id}/summary", "high"],
      ["GET /api/{AREA}/lines", "high"],
      [
        "GET /api/{AREA}/totals",
        "low",
        areaMay("contain a slash", "GET /api/orders/\\{id\\}/totals"),
      ],
      ["GET /page", "high"],
    ]);
  }, 120_000);

  it("lists a call under a route whose path starts as a text and may be given another, and reports no call to such a path", async () => {
    const app = copyOf("missing-route-express", "express-given");
    edit(
      path.join(app, "src", "server.ts"),
      "app.listen(3000);",
      `let statusPath = "/status";
export function serveStatusAt(given: string) {
  statusPath = given;
}
export function start() {
  app.get(statusPath, (_req, res) => res.json({ ok: true }));
  app.listen(3000);
}`,
    );
    fs.appendFileSync(
      path.join(app, "src", "panel.ts"),
      `
let healthUrl = "/helth";
export function checkHealthAt(given: string) {
  healthUrl = given;
}

export async function loadHealth() {
  return (await fetch("/health")).json();
}

export async function loadGivenHealth() {
  return (await fetch(healthUrl)).json();
}
`,
    );

    const report = await checkReport(app, [
      { argv: typescript("express", "fetch") },
    ]);

    expect(listed(report)).toContainEqual([
      "GET /health",
      "suss couldn't read the path this route is registered with",
    ]);
    expect(reported(report)).toEqual([]);
  }, 120_000);

  it("does the same for a path in a field that a method may write", async () => {
    const app = copyOf("missing-route-express", "express-field");
    edit(
      path.join(app, "src", "server.ts"),
      "app.listen(3000);",
      `class StatusRoute {
  path = "/status";
  serveAt(given: string) {
    this.path = given;
  }
  register() {
    app.get(this.path, (_req, res) => res.json({ ok: true }));
  }
}
export function start(given?: string) {
  const status = new StatusRoute();
  if (given) {
    status.serveAt(given);
  }
  status.register();
  app.listen(3000);
}`,
    );
    fs.appendFileSync(
      path.join(app, "src", "panel.ts"),
      `
export class HealthClient {
  url = "/helth";
  callAt(given: string) {
    this.url = given;
  }
  async load() {
    return (await fetch(this.url)).json();
  }
}

export async function loadHealth() {
  return (await fetch("/health")).json();
}
`,
    );

    const report = await checkReport(app, [
      { argv: typescript("express", "fetch") },
    ]);

    expect(listed(report)).toContainEqual([
      "GET /health",
      "suss couldn't read the path this route is registered with",
    ]);
    expect(reported(report)).toEqual([]);
  }, 120_000);
});

describe("a FastAPI app with values in its paths that suss can't read", () => {
  it("doubts what only fits a value with a slash in it, and reports the rest", async () => {
    const app = copyOf("missing-route-fastapi", "fastapi");
    fs.appendFileSync(
      path.join(app, "shop", "app", "main.py"),
      `

import os

name = os.environ["PAGE"]


@app.get(f"/pages{name}")
def page():
    return {}
`,
    );
    fs.appendFileSync(
      path.join(app, "sync", "handler.py"),
      `

AREA = os.environ["AREA"]


def fetch_help(event, context):
    return httpx.get(f"{SHOP_API_URL}/pages/help").json()


def fetch_page(event, context):
    return httpx.get(f"{SHOP_API_URL}/page").json()


def fetch_area(event, context):
    return httpx.get(f"{SHOP_API_URL}/orders/{AREA}").json()


def fetch_area_lines(event, context):
    return httpx.get(f"{SHOP_API_URL}/orders/{os.getenv('AREA')}/lines").json()
`,
    );
    edit(
      path.join(app, "sync", "serverless.yml"),
      "functions:",
      `functions:
  fetchHelp:
    handler: handler.fetch_help
  fetchPage:
    handler: handler.fetch_page
  fetchArea:
    handler: handler.fetch_area
  fetchAreaLines:
    handler: handler.fetch_area_lines`,
    );

    const report = await checkReport(app, fastapiAndLambda(app));

    expect(listed(report)).toContainEqual(HELP_LISTED);
    expect(reported(report)).toEqual([
      [
        "GET /orders/{AREA}",
        "low",
        areaMay(
          "be empty or contain a slash",
          "GET /orders/\\{order_id\\}/totals",
        ),
      ],
      ["GET /orders/{AREA}/lines", "high"],
      ["GET /orders/{param}/summary", "high"],
      ["GET /page", "high"],
    ]);
  }, 120_000);
});

describe("a Rails app whose own calls have a value in them that the deployment sets", () => {
  it("doubts what only fits a value with a slash in it, and reports the rest", async () => {
    const app = copyOf("missing-route-rails", "rails");
    fs.writeFileSync(
      path.join(app, "app", "services", "area_client.rb"),
      `class AreaClient
  AREA = ENV.fetch("AREA")

  def totals
    Faraday.get("/orders/#{AREA}")
  end

  def lines
    Faraday.get("/orders/#{ENV['AREA']}/lines")
  end
end
`,
    );

    const report = await checkReport(app, railsAndWorker(app, "faraday"));

    expect(reported(report)).toEqual([
      [
        "GET /orders/{AREA}",
        "low",
        areaMay("be empty or contain a slash", "GET /orders/\\{id\\}/totals"),
      ],
      ["GET /orders/{AREA}/lines", "high"],
      ["GET /orders/{id}/summary", "high"],
    ]);
  }, 120_000);
});
