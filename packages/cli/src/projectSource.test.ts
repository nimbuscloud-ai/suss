import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  extractSourceMb,
  firstSourceMatching,
  isProjectSourcePath,
} from "./projectSource.js";

const FETCH = /\bfetch\s*\(/;

describe("isProjectSourcePath", () => {
  it("counts a file the application is made of", () => {
    expect(isProjectSourcePath("src/api/orders.ts")).toBe(true);
    expect(isProjectSourcePath("lib/orders_client.rb")).toBe(true);
  });

  it("leaves out build scripts, tooling, config and tests", () => {
    for (const relative of [
      "scripts/fetch-local-schema.cjs",
      "tools/release.ts",
      "config/initializers/orders.rb",
      "src/__tests__/orders.ts",
      "src/orders.test.ts",
      "spec/orders_spec.rb",
      "tests/test_orders.py",
      "vite.config.ts",
      "src/orders.d.ts",
      "public/vendor.min.js",
      "app/javascript/application-bundle.js",
      "dist/index.js",
      "coverage/lcov-report/prettify.js",
    ]) {
      expect(isProjectSourcePath(relative), relative).toBe(false);
    }
  });
});

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-project-source-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(relative: string, contents: string): void {
  const file = path.join(dir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

describe("extractSourceMb", () => {
  const megabytes = (count: number): string => "x".repeat(count * 1024 * 1024);

  it("counts what the tsconfig includes, outside the folder too", () => {
    write(
      "api/tsconfig.json",
      JSON.stringify({ include: ["src/**/*.ts", "../shared/**/*.ts"] }),
    );
    write("api/src/orders.ts", megabytes(1));
    write("api/unused.ts", megabytes(4));
    write("api/src/notes.md", megabytes(4));
    write("shared/orders.ts", megabytes(2));

    expect(extractSourceMb(path.join(dir, "api"), "typescript")).toBe(3);
  });

  it("goes by the tsconfig the read is given", () => {
    write("tsconfig.json", JSON.stringify({ include: ["**/*.ts"] }));
    write("tsconfig.app.json", JSON.stringify({ include: ["app/**/*.ts"] }));
    write("app/orders.ts", megabytes(1));
    write("other.ts", megabytes(4));

    expect(
      extractSourceMb(dir, "typescript", path.join(dir, "tsconfig.app.json")),
    ).toBe(1);
  });

  it("walks a Ruby project's own folders", () => {
    write("Gemfile", "source 'https://rubygems.org'\n");
    write("app/models/order.rb", megabytes(1));
    write("vendor/bundle/gem.rb", megabytes(4));

    expect(extractSourceMb(dir, "ruby")).toBe(1);
  });

  it("is zero when the tsconfig isn't there", () => {
    expect(
      extractSourceMb(dir, "typescript", path.join(dir, "missing.json")),
    ).toBe(0);
  });
});

describe("firstSourceMatching", () => {
  it("goes into the Go modules below a folder, and leaves out their tests", () => {
    write("go.work", "go 1.24\n\nuse ./api\n");
    write("api/go.mod", "module example.com/api\n");
    write("api/routes_test.go", "mux := http.NewServeMux()\n");
    write("api/routes.go", "mux := http.NewServeMux()\n");

    expect(firstSourceMatching(dir, "go", /http\.NewServeMux\(/)).toBe(
      "api/routes.go",
    );
  });

  it("reads a Rails app's client code, which has no tsconfig", () => {
    write("Gemfile", "source 'https://rubygems.org'\ngem 'rails'\n");
    write("scripts/release.js", "await fetch('/releases');\n");
    write("public/assets/application.js", "fetch('/compiled');\n");
    write("app/assets/builds/application.js", "fetch('/bundled');\n");
    write("node_modules/lib/index.js", "fetch('/dependency');\n");
    write("vendor/javascript/chart.js", "fetch('/vendored');\n");
    write("app/javascript/legacy.min.js", "fetch('/minified');\n");
    expect(firstSourceMatching(dir, "typescript", FETCH)).toBeNull();

    write(
      "app/javascript/orders.js",
      "export const load = () => fetch('/orders.json');\n",
    );
    expect(firstSourceMatching(dir, "typescript", FETCH)).toBe(
      path.join("app", "javascript", "orders.js"),
    );
  });

  it("reads what the tsconfig includes, wherever it is", () => {
    write("tsconfig.json", JSON.stringify({ include: ["app/**/*.ts"] }));
    write("src/unused.ts", "fetch('/unused');\n");
    expect(firstSourceMatching(dir, "typescript", FETCH)).toBeNull();

    write("app/orders.ts", "export const load = () => fetch('/orders');\n");
    expect(firstSourceMatching(dir, "typescript", FETCH)).toBe(
      path.join("app", "orders.ts"),
    );
  });

  it("leaves out a script the tsconfig includes", () => {
    write("tsconfig.json", JSON.stringify({ include: ["**/*.ts"] }));
    write("scripts/schema.ts", "await fetch('/schema');\n");
    write("orders.config.ts", "await fetch('/config');\n");
    expect(firstSourceMatching(dir, "typescript", FETCH)).toBeNull();
  });

  it("reads a Ruby project anywhere but its tooling and tests", () => {
    write("Gemfile", "source 'https://rubygems.org'\n");
    write("config/boot.rb", "Net::HTTP.get(URI('https://example.test'))\n");
    expect(firstSourceMatching(dir, "ruby", /Net::HTTP/)).toBeNull();

    write("lib/orders.rb", "Net::HTTP.get(URI('https://example.test'))\n");
    expect(firstSourceMatching(dir, "ruby", /Net::HTTP/)).toBe(
      path.join("lib", "orders.rb"),
    );
  });
});
