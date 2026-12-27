import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { preloadRubyGrammar } from "@suss/adapter-ruby";

import { configuredBeside } from "./appConfig.js";
import { loadedRoutesIn } from "./loadedRoutes.js";

beforeAll(async () => {
  await preloadRubyGrammar();
});

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** A Rails root with these files under `config/`, and what its configuration covers. */
function besideOf(files: Record<string, string[]>): [string, string][] {
  const root = makeTempDir("rails-config-");
  for (const [file, lines] of Object.entries(files)) {
    const at = path.join(root, "config", file);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, [...lines, ""].join("\n"));
  }
  return configuredBeside(
    root,
    (file) => path.relative(root, file),
    loadedRoutesIn(root),
  ).map((entry) => {
    expect(entry.path).toBeUndefined();
    return [entry.file, entry.written ?? ""];
  });
}

describe("what a Rails app's configuration hands to code suss does not read", () => {
  it("covers every path for Bundler.require in application.rb and for middleware added anywhere under config", () => {
    expect(
      besideOf({
        "application.rb": [
          'require "rails"',
          "",
          "Bundler.require(*Rails.groups)",
          "",
          "module Shop",
          "  class Application < Rails::Application",
          "    config.middleware.insert_before 0, Rack::Attack",
          "  end",
          "end",
        ],
        "initializers/legacy.rb": [
          "Rails.application.config.middleware.use LegacySummary",
          "Rails.application.config.middleware.use LegacyFeed",
        ],
        "environments/production.rb": [
          "Rails.application.configure do",
          "  config.middleware.swap ActionDispatch::Static, Rack::Static",
          "end",
        ],
      }),
    ).toEqual([
      [
        "config/application.rb",
        "Bundler.require: gems loaded here can add routes and middleware",
      ],
      [
        "config/application.rb",
        "config.middleware.insert_before: middleware suss does not read",
      ],
      [
        "config/environments/production.rb",
        "config.middleware.swap: middleware suss does not read",
      ],
      [
        "config/initializers/legacy.rb",
        "Rails.application.config.middleware.use: middleware suss does not read",
      ],
    ]);
  });

  it.each([
    `config.paths["config/routes.rb"].concat(Dir[Rails.root.join("config/routes/*.rb")])`,
    `config.paths["config/routes.rb"] << "config/api.rb"`,
    `config.paths['config/routes.rb'] = ["config/routes.rb", "config/api.rb"]`,
    `config.paths.add "config/routes.rb", with: "config/api.rb"`,
  ])("covers every path for more routes files, %s", (line) => {
    expect(besideOf({ "application.rb": [line] })).toEqual([
      ["config/application.rb", "config.paths: routes files"],
    ]);
  });

  it.each([
    `# config.paths["config/routes.rb"] << "config/api.rb"`,
    `config.paths["db/migrate"] << "billing/db/migrate"`,
  ])("covers nothing for %s", (line) => {
    expect(besideOf({ "application.rb": [line] })).toEqual([]);
  });

  it("covers nothing for a config that loads no gems and adds no middleware", () => {
    expect(
      besideOf({
        "application.rb": [
          'require "rails"',
          "",
          "module Shop",
          "  class Application < Rails::Application",
          "    config.time_zone = 'UTC'",
          "  end",
          "end",
        ],
        "initializers/bundled.rb": ["Bundler.require(:tools)"],
      }),
    ).toEqual([]);
  });

  it("covers nothing for an app with no config directory", () => {
    const root = makeTempDir("rails-");
    expect(configuredBeside(root, (f) => f, loadedRoutesIn(root))).toEqual([]);
  });
});
