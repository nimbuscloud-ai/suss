/**
 * A route whose own path opens with a value the deployment sets, such
 * as `app.get(`${process.env.ROOT}/health`, h)`, with a client in the
 * same service calling it under `/shop`. The TypeScript reader writes
 * the route as `GET {ROOT}/health`, and pairing reads `{ROOT}` as the
 * origin, so whether `/shop/health` reaches it depends on the value
 * the deployment gives `ROOT`. Nothing in the run says, so a check does
 * not report the call as one to a route its service lacks. Python
 * writes the same route with a base too, and also lists it as a route
 * whose path did not read, so its check reports nothing either. Express
 * and Rails list a mount, route or scope whose path did not read that way.
 */

import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  contract,
  edit,
  fixtureCopier,
  missingRoutes,
  python,
  typescript,
} from "./__fixtures__/missingRoute.js";

const copyOf = fixtureCopier("suss-deployment-base-");

describe("a route below a base the deployment sets", () => {
  it("gives no missing route for a TypeScript call to it under the base", async () => {
    const app = copyOf("missing-route-express", "express");
    edit(
      path.join(app, "src", "server.ts"),
      "app.listen(3000);",
      [
        "app.get(`${process.env.ROOT}/health`, (req, res) => {",
        "  res.json({ ok: true });",
        "});",
        "app.listen(3000);",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(app, "src", "status.ts"),
      [
        "export async function loadHealth() {",
        '  const res = await fetch("/shop/health");',
        "  return res.ok;",
        "}",
        "",
      ].join("\n"),
    );

    expect(
      await missingRoutes(app, [{ argv: typescript("express", "fetch") }]),
    ).toEqual([]);
  }, 120_000);

  it.each([
    [
      "a default the deployment may replace",
      "default",
      'process.env.ORDERS_BASE ?? "/api/orders"',
    ],
    ["a setting with no type", "untyped", "settings.ordersBase"],
  ])(
    "gives no missing route for a TypeScript call to a router mounted under %s",
    async (_label, slug, prefix) => {
      const app = copyOf("missing-route-express", `express-mount-${slug}`);
      edit(
        path.join(app, "src", "server.ts"),
        'app.use("/api/orders", ordersRouter);',
        [
          "declare const settings: any;",
          `app.use(${prefix}, ordersRouter);`,
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(app, "src", "status.ts"),
        [
          "export async function loadShopTotals(id: string) {",
          "  const res = await fetch(`/shop/orders/${id}/totals`);",
          "  return res.ok;",
          "}",
          "",
        ].join("\n"),
      );

      expect(
        await missingRoutes(app, [{ argv: typescript("express", "fetch") }]),
      ).toEqual([]);
    },
    120_000,
  );

  it("gives no missing route for a Python call to it under the base", async () => {
    const app = copyOf("missing-route-fastapi", "fastapi");
    fs.appendFileSync(
      path.join(app, "shop", "app", "main.py"),
      [
        "",
        "import os",
        "",
        "",
        '@app.get(os.environ["ROOT"] + "/health")',
        "def health():",
        '    return {"ok": True}',
        "",
      ].join("\n"),
    );
    fs.appendFileSync(
      path.join(app, "sync", "handler.py"),
      [
        "",
        "",
        "def check_health(event, context):",
        '    return httpx.get(f"{SHOP_API_URL}/shop/health").json()',
        "",
      ].join("\n"),
    );
    const sync = path.join(app, "sync");

    expect(
      await missingRoutes(app, [
        { cwd: path.join(app, "shop"), argv: python("fastapi") },
        { cwd: sync, argv: python("httpx", "aws-lambda-python") },
        { cwd: sync, argv: contract("serverless", "serverless.yml") },
      ]),
    ).toEqual([]);
  }, 120_000);

  it.each([
    [
      "a route",
      "route",
      ['  get "#{ENV.fetch("ROOT")}/health", to: "orders#health"'],
    ],
    [
      "a scope",
      "scope",
      [
        '  scope ENV.fetch("ROOT") do',
        '    get "/health", to: "orders#health"',
        "  end",
      ],
    ],
  ])(
    "gives no missing route for %s a Worker calls under the base in Ruby",
    async (_label, slug, declared) => {
      const app = copyOf("missing-route-rails", `rails-${slug}`);
      edit(
        path.join(app, "config", "routes.rb"),
        '  mount Sidekiq::Web => "/jobs"',
        ['  mount Sidekiq::Web => "/jobs"', "", ...declared].join("\n"),
      );
      edit(
        path.join(app, "app", "controllers", "orders_controller.rb"),
        "  def totals",
        [
          "  def health",
          "    render json: { ok: true }",
          "  end",
          "",
          "  def totals",
        ].join("\n"),
      );
      fs.appendFileSync(
        path.join(app, "web", "src", "storefront.ts"),
        [
          "",
          "export async function loadHealth() {",
          "  const res = await fetch(`${process.env.SHOP_API_URL}/shop/health`);",
          "  return res.ok;",
          "}",
          "",
        ].join("\n"),
      );
      const config = path.join(app, "suss.rails.json");
      fs.writeFileSync(
        config,
        JSON.stringify({
          root: path.join(app, "app"),
          routesFile: path.join(app, "config", "routes.rb"),
        }),
      );
      const web = path.join(app, "web");

      const findings = await missingRoutes(app, [
        {
          argv: (out) => [
            "extract",
            "--lang",
            "ruby",
            "--dir",
            app,
            "-f",
            `rails=${config}`,
            "--no-cache",
            "-o",
            out,
          ],
        },
        { cwd: web, argv: typescript("fetch") },
        { cwd: web, argv: contract("wrangler", "wrangler.toml") },
      ]);

      expect(findings.map((f) => f.description)).not.toContainEqual(
        expect.stringContaining("/shop/health"),
      );
    },
    120_000,
  );
});
