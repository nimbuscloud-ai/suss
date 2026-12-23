import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readServedBesideMetadata } from "@suss/behavioral-ir";

import { CONFIG_WRAPPERS } from "./configWrappers.js";
import { nextjsFramework } from "./index.js";

let made: string[] = [];

afterEach(() => {
  for (const directory of made) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  made = [];
});

const CONFIG = `{ async rewrites() { return [{ source: "/old", destination: "/new" }]; } }`;

/** The rewrites, and whatever suss is in doubt about, for an app with this config file. */
async function servedWith(config: string, file = "next.config.ts") {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-next-config-")),
  );
  made.push(root);
  const route = path.join(root, "app/api/orders/route.ts");
  fs.mkdirSync(path.dirname(route), { recursive: true });
  fs.writeFileSync(
    route,
    "export async function GET() { return Response.json({}); }\n",
  );
  fs.writeFileSync(path.join(root, file), config);
  const tsConfigFilePath = path.join(root, "tsconfig.json");
  fs.writeFileSync(tsConfigFilePath, `{ "include": ["app"] }`);

  const [summary] = await createTypeScriptAdapter({
    tsConfigFilePath,
    frameworks: [nextjsFramework()],
    projectRoot: root,
  }).extractAll();
  const entries =
    summary === undefined
      ? []
      : (readServedBesideMetadata(summary)?.entries ?? []);
  return entries.map(
    (one) => `${one.by} ${one.path ?? one.pattern ?? one.written}`,
  );
}

describe("a next.config wrapped in a library function", () => {
  it.each([
    [
      "Sentry",
      `import { withSentryConfig } from "@sentry/nextjs";
       export default withSentryConfig(${CONFIG}, { org: "shop", tunnelRoute: "/monitoring" });`,
      ["rewrite /old", "rewrite /monitoring"],
    ],
    [
      "Sentry 7, with its options third",
      `const { withSentryConfig } = require("@sentry/nextjs");
       module.exports = withSentryConfig(${CONFIG}, { org: "shop" }, { tunnelRoute: "/monitoring" });`,
      ["rewrite /old", "rewrite /monitoring"],
    ],
    [
      "Sentry without a tunnel",
      `import { withSentryConfig } from "@sentry/nextjs";
       export default withSentryConfig(${CONFIG});`,
      ["rewrite /old"],
    ],
    [
      "Plausible",
      `import { withPlausibleProxy } from "next-plausible";
       export default withPlausibleProxy({ subdirectory: "stats", scriptPath: "/a.js", apiPath: "/e" })(${CONFIG});`,
      [
        "rewrite /old",
        "rewrite /a.js",
        "rewrite /e",
        "rewrite /stats/js/:script",
        "rewrite /stats/api/event",
      ],
    ],
    [
      "Plausible with its own paths",
      `import { withPlausibleProxy } from "next-plausible";
       export default withPlausibleProxy()(${CONFIG});`,
      [
        "rewrite /old",
        "rewrite /js/script.js",
        "rewrite /api/event",
        "rewrite /js/:script",
        "rewrite /proxy/api/event",
      ],
    ],
    [
      "Axiom",
      `const { withAxiom } = require("next-axiom");
       module.exports = withAxiom(${CONFIG});`,
      ["rewrite /old", "rewrite /_axiom/web-vitals", "rewrite /_axiom/logs"],
    ],
    [
      "next-pwa before 5.6",
      `const withPWA = require("next-pwa");
       module.exports = withPWA(${CONFIG});`,
      ["rewrite /old"],
    ],
    [
      "next-pwa from 5.6",
      `const withPWA = require("next-pwa")({ dest: "public" });
       module.exports = withPWA(${CONFIG});`,
      ["rewrite /old"],
    ],
    [
      "several, one inside the other",
      `import bundleAnalyzer from "@next/bundle-analyzer";
       import createMDX from "@next/mdx";
       import createNextIntlPlugin from "next-intl/plugin";
       import withLinaria from "next-with-linaria";
       const withAnalyzer = bundleAnalyzer({ enabled: process.env.ANALYZE === "true" });
       const withMDX = createMDX();
       const withIntl = createNextIntlPlugin("./i18n.ts");
       export default withAnalyzer(withMDX(withIntl(withLinaria(${CONFIG}))));`,
      ["rewrite /old"],
    ],
    [
      "next-compose-plugins",
      `const withPlugins = require("next-compose-plugins");
       const withTM = require("next-transpile-modules")(["@shop/ui"]);
       const withPWA = require("next-pwa");
       module.exports = withPlugins([withTM, [withPWA, { pwa: { dest: "public" } }]], ${CONFIG});`,
      ["rewrite /old"],
    ],
  ])("is read through %s", async (_, config, entries) => {
    expect(await servedWith(config)).toEqual(entries);
    expect(await servedWith(config, "next.config.mjs")).toEqual(entries);
  });

  it("is in doubt when the pack doesn't list the function", async () => {
    expect(
      await servedWith(
        `import { withShop } from "@shop/next-plugin";
         export default withShop(${CONFIG});`,
      ),
    ).toEqual(["rewrite /old", "wrapper withShop"]);
  });
});

describe("the functions the pack lists", () => {
  it.each(CONFIG_WRAPPERS.map((one) => [one.module, one.name, one] as const))(
    "%s %s states its versions and paths Next.js could serve",
    (module, _name, { versions, serves = [] }) => {
      expect(module.startsWith(versions.library)).toBe(true);
      expect(versions.versions).toMatch(/^>=\d+\.\d+\.\d+ <\d+\.\d+\.\d+$/);
      for (const [first] of serves) {
        const start =
          typeof first === "string" ? first : (first?.whenUnset ?? "/");
        expect(start === "" || start.startsWith("/")).toBe(true);
      }
    },
  );
});
