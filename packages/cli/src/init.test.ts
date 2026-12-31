import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  declaredPacks,
  formatInitReport,
  inspectProject,
  readCommands,
  settledValues,
  withReadableCode,
  withReadableContracts,
} from "./init.js";

import type { InitReport } from "./init.js";

/** Contract files each reader gives a summary for, since init asks the reader before it suggests one. */
const TEMPLATE =
  "Resources:\n  Orders:\n    Type: AWS::DynamoDB::Table\n    Properties:\n      TableName: orders\n";
const FUNCTION_TEMPLATE =
  "Resources:\n  Worker:\n    Type: AWS::Serverless::Function\n    Properties:\n      Handler: app.handler\n";
const OPENAPI_PATHS =
  "paths:\n  /orders:\n    get:\n      responses:\n        '200':\n          description: ok\n";
const STORY = [
  "import { Button } from './Button';",
  "export default { component: Button };",
  "export const Primary = { args: { label: 'Save' } };",
].join("\n");

describe("inspectProject", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-init-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function writeManifest(manifest: Record<string, unknown>): void {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify(manifest, null, 2),
    );
  }

  /**
   * The packs this project's own manifests pointed at. A TypeScript
   * project also gets the packs for what the runtime itself ships,
   * fetch and Node's own surface, which every project in the language
   * gets and which would crowd out what each test here is about.
   */
  async function names(root: string): Promise<string[]> {
    return (await inspectProject(root)).suggestions
      .filter((suggestion) => suggestion.shippedWithLanguage !== true)
      .map((s) => s.name)
      .sort();
  }

  it("picks a framework pack out of dependencies", async () => {
    writeManifest({ dependencies: { hono: "^4.0.0" } });
    expect(await names(dir)).toEqual(["hono"]);
  });

  it("offers a Swagger 2.0 document, which a project names swagger.json", async () => {
    writeManifest({});
    fs.writeFileSync(
      path.join(dir, "swagger.json"),
      JSON.stringify({
        swagger: "2.0",
        paths: { "/orders": { get: { responses: { "200": {} } } } },
      }),
    );
    expect(await names(dir)).toContain("openapi");
  });

  it("suggests the Next.js pack for a Next.js project", async () => {
    writeManifest({ dependencies: { next: "^15.0.0" } });
    expect(await names(dir)).toEqual(["nextjs"]);
  });

  it("reads devDependencies too, which is where the Lambda types live", async () => {
    writeManifest({ devDependencies: { "@types/aws-lambda": "^8.10.0" } });
    expect(await names(dir)).toEqual(["aws-lambda"]);
  });

  it("picks a client pack as well as a framework", async () => {
    writeManifest({
      dependencies: { express: "^4.0.0", axios: "^1.0.0" },
    });
    expect(await names(dir)).toEqual(["axios", "express"]);
  });

  it("finds a contract source on disk", async () => {
    writeManifest({ dependencies: {} });
    fs.writeFileSync(path.join(dir, "template.yaml"), TEMPLATE);
    const report = await inspectProject(dir);
    expect(await names(dir)).toEqual(["cloudformation"]);
    const contract = report.suggestions.find((s) => s.kind === "contract");
    expect(contract?.file).toBe("template.yaml");
  });

  it("suggests the Lambda pack for a JavaScript handler, which imports nothing that marks it", async () => {
    writeManifest({ dependencies: {} });
    fs.writeFileSync(path.join(dir, "template.yaml"), FUNCTION_TEMPLATE);
    expect(await names(dir)).toEqual(["aws-lambda", "cloudformation"]);
  });

  it("suggests the SQS pack for a handler a queue triggers, though the project never depends on the SQS client", async () => {
    writeManifest({ devDependencies: { "@types/aws-lambda": "^8.10.0" } });
    fs.writeFileSync(
      path.join(dir, "template.yaml"),
      [
        "Resources:",
        "  OrdersQueue:",
        "    Type: AWS::SQS::Queue",
        "  Worker:",
        "    Type: AWS::Serverless::Function",
        "    Properties:",
        "      Handler: app.handler",
        "      Events:",
        "        FromOrders:",
        "          Type: SQS",
        "          Properties:",
        "            Queue: !GetAtt OrdersQueue.Arn",
        "",
      ].join("\n"),
    );
    const report = await inspectProject(dir);

    expect(await names(dir)).toEqual([
      "aws-lambda",
      "aws-sqs",
      "cloudformation",
    ]);
    expect(
      report.suggestions.find((suggestion) => suggestion.name === "aws-sqs")
        ?.because,
    ).toBe(
      "TypeScript sources, and a function an SQS queue triggers in template.yaml",
    );
  });

  it("suggests the SQS pack for an event source mapping, and for a Serverless sqs event", async () => {
    writeManifest({});
    fs.writeFileSync(
      path.join(dir, "template.yaml"),
      [
        "Resources:",
        "  OrdersQueue:",
        "    Type: AWS::SQS::Queue",
        "  Worker:",
        "    Type: AWS::Lambda::Function",
        "  Drain:",
        "    Type: AWS::Lambda::EventSourceMapping",
        "    Properties:",
        "      EventSourceArn: !GetAtt OrdersQueue.Arn",
        "      FunctionName: !Ref Worker",
        "",
      ].join("\n"),
    );
    expect(await names(dir)).toContain("aws-sqs");

    fs.rmSync(path.join(dir, "template.yaml"));
    fs.writeFileSync(
      path.join(dir, "serverless.yml"),
      [
        "service: orders",
        "provider:",
        "  name: aws",
        "functions:",
        "  worker:",
        "    handler: app.handler",
        "    events:",
        "      - sqs:",
        "          arn: arn:aws:sqs:us-east-1:123456789012:orders",
        "",
      ].join("\n"),
    );
    expect(await names(dir)).toContain("aws-sqs");
  });

  it("offers the AppSync reader too for a template that declares an AppSync API", async () => {
    writeManifest({ dependencies: {} });
    fs.writeFileSync(
      path.join(dir, "template.yaml"),
      "Resources:\n  Api:\n    Type: AWS::AppSync::GraphQLApi\n",
    );
    expect(await names(dir)).toEqual(["appsync", "cloudformation"]);
  });

  it("offers the packs for what the runtime itself ships", async () => {
    writeManifest({ dependencies: { hono: "^4.0.0" } });
    const report = await inspectProject(dir);
    const shipped = report.suggestions
      .filter((suggestion) => suggestion.shippedWithLanguage === true)
      .map((s) => s.name)
      .sort();
    expect(shipped).toEqual(["fetch", "node"]);
  });

  it("sets up a project whose only client is fetch, once a file calls it", async () => {
    writeManifest({ name: "web" });
    fs.mkdirSync(path.join(dir, "src", "lib"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "src", "lib", "orders.js"),
      "export const load = () => window.fetch(`/api/orders`);\n",
    );

    const report = await inspectProject(dir);
    expect(declaredPacks(report).map((s) => s.name)).toEqual(["fetch"]);
    expect(report.suggestions.find((s) => s.name === "fetch")?.because).toBe(
      `fetch is called in ${path.join("src", "lib", "orders.js")}`,
    );
    expect(formatInitReport(report)).toContain(
      "suss extract -f fetch -f node -o summaries/code.json",
    );
  });

  it("leaves out the packs the language ships when nothing calls them", async () => {
    writeManifest({ name: "tooling" });
    fs.writeFileSync(
      path.join(dir, "build.ts"),
      "const refetch = () => api.fetch('x');\nrefetch();\n",
    );

    const report = await inspectProject(dir);
    expect(report.suggestions).toEqual([]);
    expect(declaredPacks(report)).toEqual([]);
  });

  it("does not count a call a test makes", async () => {
    writeManifest({ name: "tooling" });
    fs.mkdirSync(path.join(dir, "e2e-tests"));
    fs.writeFileSync(
      path.join(dir, "e2e-tests", "login.ts"),
      "await fetch('/login');\n",
    );
    fs.writeFileSync(
      path.join(dir, "rules.test.mjs"),
      "await fetch('/rules');\n",
    );

    expect(declaredPacks(await inspectProject(dir))).toEqual([]);
  });

  it("does not count a call inside a folder that is a project of its own", async () => {
    writeManifest({ name: "root" });
    fs.mkdirSync(path.join(dir, "web"));
    fs.writeFileSync(path.join(dir, "web", "package.json"), "{}");
    fs.writeFileSync(path.join(dir, "web", "api.ts"), "fetch('/orders');\n");

    expect(declaredPacks(await inspectProject(dir))).toEqual([]);
  });

  it("finds an OpenAPI document named after the product by its version line", async () => {
    writeManifest({});
    fs.mkdirSync(path.join(dir, "api", "openapi"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "api", "openapi", "orders.yaml"),
      `# The orders API.\n\nopenapi: 3.0.1\ninfo:\n  title: Orders\n${OPENAPI_PATHS}`,
    );
    fs.writeFileSync(
      path.join(dir, "api", "openapi", "settings.json"),
      JSON.stringify({ spaces: 2 }),
    );

    const contracts = (await inspectProject(dir)).suggestions.filter(
      (s) => s.kind === "contract",
    );
    expect(contracts.map((s) => s.file)).toEqual([
      path.join("api", "openapi", "orders.yaml"),
    ]);
  });

  it("names one pack once, however many things point at it", async () => {
    writeManifest({
      dependencies: { "react-router": "^7.0.0", "react-router-dom": "^7.0.0" },
    });
    expect(await names(dir)).toEqual(["react-router"]);
  });

  it("ignores node_modules, which would otherwise match everything", async () => {
    writeManifest({ dependencies: {} });
    const nested = path.join(dir, "node_modules", "some-package");
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, "schema.prisma"), "");
    expect(await names(dir)).toEqual([]);
  });

  it("leaves a nested project's schemas to that project", async () => {
    // A directory with its own package.json is its own project, so claiming
    // its schema here would report a sibling service's contract as this one's.
    writeManifest({ dependencies: {} });
    const nested = path.join(dir, "services", "other");
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, "package.json"), "{}");
    fs.writeFileSync(path.join(nested, "template.yaml"), TEMPLATE);

    expect(await names(dir)).toEqual([]);
  });

  it("still reads a subdirectory that is part of this project", async () => {
    writeManifest({ dependencies: {} });
    const nested = path.join(dir, "infra");
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, "template.yaml"), TEMPLATE);

    expect(await names(dir)).toEqual(["cloudformation"]);
  });

  it("notices whether the project has a tsconfig", async () => {
    writeManifest({ dependencies: { hono: "^4.0.0" } });
    expect((await inspectProject(dir)).tsconfig).toBeNull();
    fs.writeFileSync(path.join(dir, "tsconfig.json"), "{}");
    expect((await inspectProject(dir)).tsconfig).not.toBeNull();
  });

  it("survives a package.json that will not parse", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), "{ not json");
    await expect(inspectProject(dir)).resolves.toBeDefined();
  });

  it("suggests the Python packs for the libraries a requirements file names", async () => {
    fs.writeFileSync(
      path.join(dir, "requirements.txt"),
      "fastapi>=0.110\nFlask-RESTX~=1.3\n",
    );
    expect(await names(dir)).toEqual(["fastapi", "flask-restx"]);
  });

  it("reads a Python project's libraries out of pyproject too", async () => {
    fs.writeFileSync(
      path.join(dir, "pyproject.toml"),
      '[project]\nname = "svc"\ndependencies = ["fastapi"]\n',
    );
    expect(await names(dir)).toEqual(["fastapi"]);
  });

  it("suggests the Ruby pack for the gem a lock file names", async () => {
    fs.writeFileSync(
      path.join(dir, "Gemfile.lock"),
      "DEPENDENCIES\n  graphql (~> 2.0)\n",
    );
    expect(await names(dir)).toEqual(["graphql-ruby"]);
  });

  it("suggests the rails pack for a project depending on the rails gem", async () => {
    fs.writeFileSync(
      path.join(dir, "Gemfile.lock"),
      "DEPENDENCIES\n  rails (~> 7.1)\n",
    );
    // ActiveRecord and ActiveJob come with Rails, so the same gem points at all three.
    expect(await names(dir)).toEqual(["activejob", "activerecord", "rails"]);
  });

  it("suggests the sidekiq pack for a project depending on the sidekiq gem", async () => {
    fs.writeFileSync(
      path.join(dir, "Gemfile.lock"),
      "DEPENDENCIES\n  sidekiq (~> 7.2)\n",
    );
    expect(await names(dir)).toEqual(["sidekiq"]);
  });

  it("prints the config init --write would write, not the pack's example", async () => {
    fs.writeFileSync(
      path.join(dir, "Gemfile.lock"),
      "DEPENDENCIES\n  rails (~> 7.1)\n",
    );
    fs.mkdirSync(path.join(dir, "config"));
    fs.writeFileSync(
      path.join(dir, "config", "database.yml"),
      "default:\n  adapter: postgresql\n",
    );
    const output = formatInitReport(await inspectProject(dir));

    expect(output).toContain(
      "activerecord reads suss.activerecord.json. The value comes from the adapter in config/database.yml.",
    );
    expect(output).toContain(
      "Write this to suss.activerecord.json, or run `suss init --write`:",
    );
    expect(output).toContain('{"storageSystem":"postgresql"}');
    expect(output).toContain('{"root":"app","routesFile":"config/routes.rb"}');
    expect(output).not.toContain("doesn't read anything until you tell it");
    expect(output).not.toContain("engines/*");
  });

  it("takes a Rails app's database from the sample database.yml it checks in, over its driver gems", async () => {
    fs.writeFileSync(
      path.join(dir, "Gemfile.lock"),
      "DEPENDENCIES\n  rails (~> 7.1)\n  sqlite3\n  pg\n",
    );
    fs.mkdirSync(path.join(dir, "config"));
    fs.writeFileSync(
      path.join(dir, "config", "database.yml.sample"),
      "local: &local\n  adapter: sqlite3\ndevelopment:\n  primary:\n    <<: *local\n",
    );
    const report = await inspectProject(dir);
    const activerecord = report.suggestions.find(
      (one) => one.name === "activerecord",
    );

    expect(
      activerecord?.configuration === undefined
        ? null
        : settledValues(activerecord.configuration, dir, "ruby"),
    ).toEqual({
      values: { storageSystem: "sqlite" },
      from: "the development adapter in config/database.yml.sample",
      choice:
        "The project declares more than one database, and init took sqlite from the development adapter in config/database.yml.sample over postgresql from pg in Gemfile.lock.",
    });
    expect(formatInitReport(report)).toContain(
      "-f activerecord=suss.activerecord.json",
    );
  });

  it("takes the database from the driver each language's manifest declares", async () => {
    const cases = [
      {
        files: {
          "pyproject.toml":
            '[project]\nname = "svc"\ndependencies = ["fastapi", "sqlmodel", "psycopg[binary]"]\n',
        },
        pack: "sqlmodel",
        language: "python" as const,
        expected: { storageSystem: "postgresql" },
        from: "psycopg in pyproject.toml",
      },
      {
        files: {
          "requirements.txt": "fastapi\nsqlalchemy\naiosqlite\n",
        },
        pack: "sqlalchemy",
        language: "python" as const,
        expected: { storageSystem: "sqlite" },
        from: "aiosqlite in requirements.txt",
      },
      {
        files: {
          "package.json": JSON.stringify({
            dependencies: { "drizzle-orm": "1", "better-sqlite3": "9" },
          }),
        },
        pack: "drizzle",
        language: "typescript" as const,
        expected: { storageSystem: "sqlite" },
        from: "better-sqlite3 in dependencies",
      },
    ];
    for (const one of cases) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-init-db-"));
      for (const [name, text] of Object.entries(one.files)) {
        fs.writeFileSync(path.join(root, name), text);
      }
      const configuration = (await inspectProject(root)).suggestions.find(
        (suggestion) => suggestion.name === one.pack,
      )?.configuration;

      expect(
        configuration === undefined
          ? null
          : settledValues(configuration, root, one.language),
        one.pack,
      ).toEqual({ values: one.expected, from: one.from });
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("takes the database from a DATABASE_URL in an environment file over a driver", async () => {
    fs.writeFileSync(
      path.join(dir, "requirements.txt"),
      "fastapi\nsqlalchemy\npsycopg2-binary\n",
    );
    fs.writeFileSync(
      path.join(dir, ".env.example"),
      "SECRET=x\nDATABASE_URL=mysql+pymysql://app@db/app\n",
    );
    const configuration = (await inspectProject(dir)).suggestions.find(
      (suggestion) => suggestion.name === "sqlalchemy",
    )?.configuration;

    expect(
      configuration === undefined
        ? null
        : settledValues(configuration, dir, "python")?.values,
    ).toEqual({ storageSystem: "mysql" });
  });

  it("leaves a database driver another language declares out of the choice", async () => {
    fs.writeFileSync(
      path.join(dir, "requirements.txt"),
      "fastapi\nsqlalchemy\naiosqlite\n",
    );
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ dependencies: { pg: "8" } }),
    );
    const configuration = (await inspectProject(dir)).suggestions.find(
      (suggestion) => suggestion.name === "sqlalchemy",
    )?.configuration;

    expect(
      configuration === undefined
        ? null
        : settledValues(configuration, dir, "python"),
    ).toEqual({
      values: { storageSystem: "sqlite" },
      from: "aiosqlite in requirements.txt",
    });
  });

  it("passes a pack its config file only when the report says what to write to it", async () => {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ dependencies: { "drizzle-orm": "1", hono: "4" } }),
    );
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "index.ts"), "export {};\n");
    const report = await inspectProject(dir);
    const output = formatInitReport(report);

    expect(output).toMatch(/-f drizzle(?!=)/);
    expect(output).not.toContain("suss.drizzle.json");

    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        dependencies: { "drizzle-orm": "1", hono: "4", mysql2: "3" },
      }),
    );
    const withDriver = formatInitReport(await inspectProject(dir));
    expect(withDriver).toContain(
      "Write this to suss.drizzle.json, or run `suss init --write`:",
    );
    expect(withDriver).toContain("-f drizzle=suss.drizzle.json");
  });

  it("says a pack's config file is already there instead of printing values", async () => {
    fs.writeFileSync(
      path.join(dir, "Gemfile.lock"),
      "DEPENDENCIES\n  graphql (~> 2.0)\n",
    );
    fs.writeFileSync(
      path.join(dir, "suss.graphql-ruby.json"),
      '{ "root": "app/schema" }\n',
    );
    const output = formatInitReport(await inspectProject(dir));

    expect(output).toContain(
      "graphql-ruby reads suss.graphql-ruby.json, which is already here.",
    );
    expect(output).not.toContain('{"root":"app/graphql"}');
  });

  it("says which per-project config a suggested pack needs", async () => {
    fs.writeFileSync(
      path.join(dir, "Gemfile.lock"),
      "DEPENDENCIES\n  graphql (~> 2.0)\n",
    );
    const suggestion = (await inspectProject(dir)).suggestions[0];
    expect(suggestion?.language).toBe("ruby");
    expect(suggestion?.configuration?.required).toBe(true);
    expect(suggestion?.configuration?.example).toEqual({ root: "app/graphql" });
  });

  it("says which framework it knows and cannot read, rather than a bare no-match", async () => {
    fs.writeFileSync(path.join(dir, "requirements.txt"), "flask==3.0.0\n");
    const report = await inspectProject(dir);
    expect(report.suggestions).toEqual([]);
    expect(report.recognizedWithoutPack).toEqual(["flask"]);

    const output = formatInitReport(report);
    expect(output).toContain("depends on flask");
    expect(output).toContain("no pack for");
  });

  it("names a framework it cannot read even when another pack matched", async () => {
    fs.writeFileSync(
      path.join(dir, "Gemfile.lock"),
      "GEM\n  specs:\n    grape (2.0.0)\n    faraday (2.9.0)\n\nDEPENDENCIES\n  grape\n  faraday\n",
    );
    const report = await inspectProject(dir);
    expect(declaredPacks(report).length).toBeGreaterThan(0);
    expect(report.recognizedWithoutPack).toEqual(["grape"]);
    expect(formatInitReport(report)).toContain(
      "This project depends on grape, which suss knows and has no pack for yet",
    );
  });

  it("reports a manifest it could not read rather than saying nothing", async () => {
    fs.writeFileSync(
      path.join(dir, "setup.py"),
      "setup(install_requires=read_requirements())\n",
    );
    const report = await inspectProject(dir);
    expect(report.suggestions).toEqual([]);
    expect(report.unread?.[0]?.where).toBe("setup.py");
  });

  it("reports a setup.cfg that points its dependency list somewhere else", async () => {
    fs.writeFileSync(
      path.join(dir, "setup.cfg"),
      "[options]\ninstall_requires = file: requirements.txt\n",
    );
    const report = await inspectProject(dir);
    expect(report.suggestions).toEqual([]);
    expect(report.unread?.[0]?.where).toBe("setup.cfg");
  });

  it("reports a submodule nobody checked out, whose code it cannot read", async () => {
    fs.writeFileSync(
      path.join(dir, ".gitmodules"),
      '[submodule "libs/framework"]\n\tpath = libs/framework\n',
    );
    fs.mkdirSync(path.join(dir, "libs", "framework"), { recursive: true });
    expect((await inspectProject(dir)).unread?.[0]?.reason).toContain(
      "not checked out",
    );
  });

  it("names the languages it found source for", async () => {
    fs.writeFileSync(path.join(dir, "requirements.txt"), "fastapi\n");
    expect((await inspectProject(dir)).languages).toEqual(["python"]);
  });

  function writeProject(files: Record<string, string>): void {
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
  }

  const GO_MOD = [
    "module example.com/shop",
    "",
    "require (",
    "\tgithub.com/labstack/echo/v4 v4.12.0",
    "\tgithub.com/jackc/pgx/v5 v5.7.1",
    "\tgorm.io/gorm v1.25.0 // indirect",
    ")",
    "",
  ].join("\n");

  it("suggests the pack for database/sql in a project that imports it, with the database its driver is for", async () => {
    writeProject({
      "go.mod": GO_MOD,
      "main.go":
        'package main\n\nimport "net/http"\n\nvar mux = http.NewServeMux()\n',
      "store/store.go": 'package store\n\nimport "database/sql"\n',
    });
    const report = await inspectProject(dir);
    const suggested = report.suggestions.find(
      ({ name }) => name === "database-sql",
    );

    expect(report.languages).toEqual(["go"]);
    expect(suggested?.calledIn).toBe(path.join("store", "store.go"));
    expect(
      suggested?.configuration === undefined
        ? null
        : settledValues(suggested.configuration, dir, "go"),
    ).toEqual({
      values: { storageSystem: "postgresql" },
      from: "github.com/jackc/pgx/v5 in go.mod",
    });
  });

  it("asks for no database in a Go project that never imports database/sql", async () => {
    writeProject({
      "go.mod": GO_MOD,
      "main.go":
        'package main\n\nimport "net/http"\n\nvar mux = http.NewServeMux()\n',
    });
    const report = await inspectProject(dir);

    expect(report.suggestions.map(({ name }) => name).sort()).toEqual([
      "go-http",
      "go-net-http",
    ]);
    expect(formatInitReport(report)).not.toContain("suss.database-sql.json");
  });

  it.each([
    ["gin", "github.com/gin-gonic/gin"],
    ["chi", "github.com/go-chi/chi/v5"],
    ["chi", "github.com/go-chi/chi"],
    ["gorilla-mux", "github.com/gorilla/mux"],
  ])("suggests %s for a Go project that requires %s", async (pack, module) => {
    writeProject({
      "go.mod": `module example.com/shop\n\nrequire ${module} v1.0.0\n`,
      "main.go": "package main\n",
    });
    const report = await inspectProject(dir);

    expect(report.suggestions.map(({ name }) => name)).toContain(pack);
    expect(report.recognizedWithoutPack).toEqual([]);
  });

  it("knows a Go library by its path without the major version, and leaves out one only another library needs", async () => {
    writeProject({ "go.mod": GO_MOD, "main.go": "package main\n" });
    expect((await inspectProject(dir)).recognizedWithoutPack).toEqual(["Echo"]);
  });

  it("suggests axum and reqwest for a Rust workspace, and lists the libraries without a pack", async () => {
    writeProject({
      "Cargo.toml": '[workspace]\nmembers = ["api"]\n',
      "api/Cargo.toml": [
        "[package]",
        'name = "api"',
        "",
        "[dependencies]",
        'axum = "0.8"',
        'reqwest = "0.12"',
        'sqlx = "0.8"',
        "",
        "[dev-dependencies]",
        'diesel = "2"',
        "",
      ].join("\n"),
      "api/src/main.rs": "fn main() {}\n",
    });
    const report = await inspectProject(dir);

    expect(report.languages).toEqual(["rust"]);
    expect(report.suggestions.map(({ name }) => name).sort()).toEqual([
      "axum",
      "reqwest",
    ]);
    expect(report.recognizedWithoutPack).toEqual(["sqlx"]);
    expect(formatInitReport(report)).toContain(
      "suss extract --lang rust -f axum -f reqwest",
    );
  });

  it("suggests the Lambda pack for Python and Ruby handlers a template points at", async () => {
    fs.writeFileSync(path.join(dir, "template.yaml"), FUNCTION_TEMPLATE);
    fs.writeFileSync(path.join(dir, "requirements.txt"), "boto3\n");
    fs.writeFileSync(path.join(dir, "Gemfile"), 'gem "aws-sdk-s3"\n');
    const suggested = (await inspectProject(dir)).suggestions
      .filter((suggestion) => suggestion.kind === "framework")
      .map((suggestion) => [suggestion.name, suggestion.language]);

    expect(suggested).toEqual(
      expect.arrayContaining([
        ["aws-lambda-python", "python"],
        ["aws-lambda-ruby", "ruby"],
      ]),
    );
  });
});

describe("formatInitReport", () => {
  it("prints one extract command covering every pack", () => {
    const output = formatInitReport({
      root: "/project",
      tsconfig: "/project/tsconfig.json",
      suggestions: [
        {
          name: "hono",
          packageName: "@suss/framework-hono",
          because: "hono in dependencies",
          kind: "framework",
        },
        {
          name: "axios",
          packageName: "@suss/client-axios",
          because: "axios in dependencies",
          kind: "client",
        },
      ],
    });

    // One pass over the project reads every pack, so one command does.
    expect(output).toContain("suss extract -f hono -f axios");
    // The packs ship inside the CLI, so the install step names it alone.
    expect(output).toContain("npm install --save-dev @suss/cli");
    expect(output).not.toContain("@suss/framework-hono");
  });

  it("puts the file it found into the contract command", () => {
    const output = formatInitReport({
      root: "/project",
      tsconfig: null,
      suggestions: [
        {
          name: "cloudformation",
          packageName: "@suss/contract-cloudformation",
          because: "a SAM template at template.yaml",
          kind: "contract",
          file: "template.yaml",
        },
      ],
    });

    expect(output).toContain(
      "suss contract --from cloudformation template.yaml",
    );
  });

  it("gives each language its own extract command, and names the config file", () => {
    const output = formatInitReport({
      root: "/project",
      tsconfig: null,
      languages: ["typescript", "ruby"],
      suggestions: [
        {
          name: "hono",
          packageName: "@suss/framework-hono",
          because: "hono in dependencies",
          kind: "framework",
          language: "typescript",
        },
        {
          name: "graphql-ruby",
          packageName: "@suss/framework-graphql-ruby",
          because: "graphql in Gemfile.lock",
          kind: "framework",
          language: "ruby",
          configuration: {
            file: "suss.graphql-ruby.json",
            example: { root: "app/graphql" },
            required: true,
            why: "the directory your schema lives in.",
          },
        },
      ],
    });

    // With Ruby beside it, a bare extract would read the directory as
    // whichever language the manifest says, so the TypeScript one says so.
    expect(output).toContain(
      "suss extract --lang typescript -f hono -o summaries/typescript.json",
    );
    expect(output).toContain(
      "suss extract --lang ruby -f graphql-ruby=suss.graphql-ruby.json",
    );
    expect(output).toContain('{"root":"app/graphql"}');
  });

  it("writes a folder's commands to run from where init ran, into one summaries folder", () => {
    const commands = readCommands(
      {
        root: "/repo/services/api",
        tsconfig: null,
        languages: ["ruby"],
        suggestions: [
          {
            name: "graphql-ruby",
            packageName: "@suss/framework-graphql-ruby",
            because: "graphql in Gemfile.lock",
            kind: "framework",
            language: "ruby",
            configuration: {
              file: "suss.graphql-ruby.json",
              example: { root: "app/graphql" },
              required: true,
              why: "the directory your schema lives in.",
            },
          },
          {
            name: "openapi",
            packageName: "@suss/contract-openapi",
            because: "an OpenAPI document at openapi.yaml",
            kind: "contract",
            file: "openapi.yaml",
          },
        ],
      },
      "services/api",
    );

    expect(commands.map((command) => command.args.join(" "))).toEqual([
      "extract --dir services/api --lang ruby -f graphql-ruby=services/api/suss.graphql-ruby.json -o summaries/services-api-code.json",
      "contract --from openapi services/api/openapi.yaml -o summaries/services-api-openapi.json",
    ]);
    expect(commands[0]?.needsConfig).toEqual([
      "services/api/suss.graphql-ruby.json",
    ]);
  });

  it("lists a command's packs in the order the report groups them", () => {
    const pack = (name: string, kind: "framework" | "client" | "effects") => ({
      name,
      packageName: `@suss/${name}`,
      because: `${name} in dependencies`,
      kind,
      language: "typescript" as const,
    });
    const [extract] = readCommands({
      root: "/project",
      tsconfig: null,
      suggestions: [
        pack("prisma", "effects"),
        pack("fetch", "client"),
        pack("hono", "framework"),
      ],
    });

    expect(extract?.args.join(" ")).toBe(
      "extract -f hono -f fetch -f prisma -o summaries/code.json",
    );
  });

  it("keeps an effects pack's warning to its own language", () => {
    const output = formatInitReport({
      root: "/project",
      tsconfig: "/project/tsconfig.json",
      languages: ["typescript", "python"],
      suggestions: [
        {
          name: "react",
          packageName: "@suss/framework-react",
          because: "react in dependencies",
          kind: "framework",
          language: "typescript",
        },
        {
          name: "sqlalchemy",
          packageName: "@suss/framework-sqlalchemy",
          because: "sqlalchemy in pyproject.toml",
          kind: "effects",
          language: "python",
        },
      ],
    });

    expect(output).toContain(
      "suss extract --lang typescript -f react -o summaries/typescript.json",
    );
    expect(output).toContain("suss extract --lang python -f sqlalchemy ...");
    expect(output).not.toContain("-f react -f sqlalchemy");
  });

  it("says what it could not read, so an empty answer is not mistaken for none", () => {
    const output = formatInitReport({
      root: "/project",
      tsconfig: null,
      languages: ["python"],
      suggestions: [],
      unread: [
        {
          where: "setup.py",
          reason: "its install_requires is computed rather than written out.",
        },
      ],
    });

    expect(output).toContain("Unread");
    expect(output).toContain("setup.py");
  });

  it("says so plainly when nothing matched", () => {
    const output = formatInitReport({
      root: "/project",
      tsconfig: null,
      suggestions: [],
    });

    expect(output).toContain(
      "suss didn't find anything in /project that matches a pack",
    );
    expect(output).toContain("suss --help");
  });
});

describe("a project with more than one contract file", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-contracts-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("names each SAM template, since two are two services", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    fs.mkdirSync(path.join(dir, "orders"));
    fs.mkdirSync(path.join(dir, "billing"));
    fs.writeFileSync(path.join(dir, "orders", "template.yaml"), TEMPLATE);
    fs.writeFileSync(path.join(dir, "billing", "template.yaml"), TEMPLATE);

    const report = await inspectProject(dir);
    const files = report.suggestions
      .filter((suggestion) => suggestion.name === "cloudformation")
      .map((suggestion) => suggestion.file)
      .sort();

    expect(files).toEqual(["billing/template.yaml", "orders/template.yaml"]);
  });

  it("tells a GraphQL schema apart from the operations beside it", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    fs.writeFileSync(
      path.join(dir, "schema.graphql"),
      "type Query { viewer: User }\ntype User { id: ID! }\n",
    );
    fs.mkdirSync(path.join(dir, "app"));
    fs.writeFileSync(
      path.join(dir, "app", "viewer-fragment.graphql"),
      "fragment CachedViewer on User { id }\n",
    );

    const report = await inspectProject(dir);
    const read = Object.fromEntries(
      report.suggestions
        .filter((suggestion) => suggestion.kind === "contract")
        .map((suggestion) => [suggestion.name, suggestion.file]),
    );

    expect(read).toEqual({ graphql: "schema.graphql" });
  });

  it("reads a directory of operations, and leaves a fragment alone", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    fs.mkdirSync(path.join(dir, "operations"));
    fs.writeFileSync(
      path.join(dir, "operations", "viewer.graphql"),
      "query Viewer { viewer { id ...Cached } }\n",
    );
    fs.writeFileSync(
      path.join(dir, "operations", "cached.graphql"),
      "fragment Cached on User { id }\n",
    );

    const report = await inspectProject(dir);
    const read = report.suggestions
      .filter((suggestion) => suggestion.kind === "contract")
      .map((suggestion) => `${suggestion.name} ${suggestion.file}`);

    expect(read).toEqual(["graphql-documents operations"]);
  });
});

describe("a reader that walks a directory", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-walked-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("is named once for everything under it", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    for (const component of ["Button", "Chip", "Table"]) {
      const under = path.join(dir, "src", "components", component);
      fs.mkdirSync(under, { recursive: true });
      fs.writeFileSync(path.join(under, `${component}.stories.tsx`), STORY);
    }

    const report = await inspectProject(dir);
    const stories = report.suggestions.filter((s) => s.name === "storybook");

    expect(stories.map((s) => s.file)).toEqual([
      path.join("src", "components"),
    ]);
  });

  it("prints no command for stories the reader finds nothing in, and says why", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    fs.mkdirSync(path.join(dir, "src", "__stories__"), { recursive: true });
    // A story that renders through a setup function has no component.
    fs.writeFileSync(
      path.join(dir, "src", "__stories__", "App.stories.ts"),
      "export default { title: 'Chat', render: () => ({}) };\nexport const Full = { args: {} };\n",
    );

    const report = await withReadableContracts(await inspectProject(dir));
    const printed = formatInitReport(report);

    expect(report.suggestions.filter((s) => s.kind === "contract")).toEqual([]);
    expect(report.emptyContracts).toEqual([
      {
        name: "storybook",
        because: `Storybook stories under ${path.join("src", "__stories__")}`,
        file: path.join("src", "__stories__"),
        reason: "the storybook reader didn't find anything it reads there",
        warnings: [],
      },
    ]);
    expect(printed).not.toContain("suss contract");
    expect(printed).toContain("Contracts left out");
  });

  it("leaves the readers out of inspectProject, which check and --out-dir run on a time budget", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    fs.writeFileSync(path.join(dir, "openapi.json"), "{ not json");

    const report = await inspectProject(dir);

    const contracts = report.suggestions.filter((s) => s.kind === "contract");
    expect(contracts.map((s) => `${s.name} ${s.file}`)).toEqual([
      "openapi openapi.json",
    ]);
    expect(report.emptyContracts).toBeUndefined();
  });

  it("says why it prints no command for a contract its reader cannot parse", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    fs.writeFileSync(path.join(dir, "openapi.json"), "{ not json");

    const report = await withReadableContracts(await inspectProject(dir));

    expect(report.suggestions.filter((s) => s.kind === "contract")).toEqual([]);
    expect(report.emptyContracts?.[0]?.reason).toMatch(
      /^the openapi reader could not read it: /,
    );
  });

  it("keeps a reader quiet while init checks it, and shows what it said under the skipped contract", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    fs.writeFileSync(
      path.join(dir, "openapi.yaml"),
      "openapi: 3.0.3\npaths:\n  /orders:\n    $ref: ./paths/orders.yaml\n",
    );
    const written: string[] = [];
    const spy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        written.push(String(chunk));
        return true;
      });

    let report: InitReport;
    try {
      report = await withReadableContracts(await inspectProject(dir));
    } finally {
      spy.mockRestore();
    }

    expect(written).toEqual([]);
    expect(report.emptyContracts?.[0]?.warnings).toEqual([
      expect.stringContaining("could not read paths/orders.yaml"),
    ]);
    expect(formatInitReport(report)).toContain(
      "could not read paths/orders.yaml",
    );
  });

  it("gives two files read by one reader their own output", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    for (const name of ["schema-main", "schema-staging"]) {
      fs.writeFileSync(
        path.join(dir, `${name}.graphql`),
        "type Query { viewer: String }\n",
      );
    }

    const printed = formatInitReport(await inspectProject(dir));

    expect(printed).toContain("-o summaries/graphql-schema-main.json");
    expect(printed).toContain("-o summaries/graphql-schema-staging.json");
  });

  it("reads a query file as a document, whatever its fields are called", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(
      path.join(dir, "src", "product.graphql"),
      "query Product($slug: String!) { product(slug: $slug) { id type } }\n",
    );

    const report = await inspectProject(dir);
    const read = report.suggestions
      .filter((s) => s.kind === "contract")
      .map((s) => s.name);

    expect(read).toEqual(["graphql-documents"]);
  });

  it("finds operations kept well down the tree, next to the screens that send them", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    const deep = path.join(dir, "src", "helpers", "backend", "gql", "queries");
    fs.mkdirSync(deep, { recursive: true });
    fs.writeFileSync(
      path.join(deep, "Orders.graphql"),
      "query Orders { orders { id } }\n",
    );

    const report = await inspectProject(dir);
    const read = report.suggestions
      .filter((s) => s.kind === "contract")
      .map((s) => `${s.name} ${s.file}`);

    expect(read).toEqual([
      `graphql-documents ${path.join("src", "helpers", "backend", "gql", "queries")}`,
    ]);
  });

  it("leaves out a schema kept as a test fixture", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    const fixture = path.join(dir, "src", "generate", "__tests__", "fixture");
    fs.mkdirSync(fixture, { recursive: true });
    fs.writeFileSync(
      path.join(fixture, "schema.graphql"),
      "type Query { ledger: String }\n",
    );

    const report = await inspectProject(dir);

    expect(report.suggestions.filter((s) => s.kind === "contract")).toEqual([]);
  });
});

describe("an OpenAPI document with a client generated from it", () => {
  const FIXTURES = path.resolve(__dirname, "../../../fixtures/upstream-spec");

  it.each([
    ["rails", "vendor/ledger_client"],
    ["fastapi", "clients/ledger_client"],
    ["express", "src/generated/ledger"],
  ])(
    "lists it apart in a %s app, as a contract for a service the code may call",
    async (fixture, client) => {
      const report = await inspectProject(path.join(FIXTURES, fixture));
      const documents = Object.fromEntries(
        report.suggestions
          .filter((suggestion) => suggestion.name === "openapi")
          .map((suggestion) => [suggestion.file, suggestion.calledThrough]),
      );

      expect(documents).toEqual({
        "openapi/internal-v1.json": undefined,
        "openapi/ledger.json": client,
      });
      expect(formatInitReport(report)).toContain(
        [
          "  Contracts for services your code may call",
          `    openapi          an OpenAPI document at openapi/ledger.json, with a client generated from it in ${client}`,
        ].join("\n"),
      );
    },
  );

  describe("in a project of its own", () => {
    let dir: string;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-generated-client-"));
      fs.writeFileSync(path.join(dir, "package.json"), "{}");
      fs.writeFileSync(
        path.join(dir, "openapi.yaml"),
        openapiWith(["/orders"]),
      );
    });

    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    function writeClient(title: string): void {
      const client = path.join(dir, "src", "billing");
      fs.mkdirSync(path.join(client, ".openapi-generator"), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(client, ".openapi-generator", "FILES"),
        "api.ts\n",
      );
      fs.writeFileSync(
        path.join(client, "api.ts"),
        `/**\n * ${title}\n *\n * NOTE: This class is auto generated by OpenAPI Generator (https://openapi-generator.tech).\n */\nexport class BillingApi {}\n`,
      );
    }

    it("leaves the document with the others when the client was generated from another one", async () => {
      writeClient("Billing");

      const report = await inspectProject(dir);

      expect(
        report.suggestions.find((suggestion) => suggestion.name === "openapi")
          ?.calledThrough,
      ).toBeUndefined();
    });

    it("matches the client by the document's title", async () => {
      writeClient("orders");

      const report = await inspectProject(dir);

      expect(
        report.suggestions.find((suggestion) => suggestion.name === "openapi")
          ?.calledThrough,
      ).toBe(path.join("src", "billing"));
    });
  });
});

/** An OpenAPI document with one GET per path. */
function openapiWith(paths: readonly string[]): string {
  return [
    "openapi: 3.0.3",
    "info: { title: orders, version: '1' }",
    "paths:",
    ...paths.flatMap((one) => [
      `  ${one}:`,
      "    get:",
      "      responses:",
      "        '200':",
      "          description: ok",
    ]),
  ].join("\n");
}

describe("contract files that declare the same boundaries", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-covered-"));
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    fs.mkdirSync(path.join(dir, "spec", "groups"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function offered(): Promise<InitReport> {
    return await withReadableContracts(await inspectProject(dir));
  }

  const contractFiles = (report: InitReport): Array<string | undefined> =>
    report.suggestions
      .filter((suggestion) => suggestion.kind === "contract")
      .map((suggestion) => suggestion.file);

  it("offers a spec once when a bundle and a tag group repeat its operations", async () => {
    const all = ["/orders", "/orders/{id}", "/invoices"];
    fs.writeFileSync(path.join(dir, "spec", "index.yaml"), openapiWith(all));
    // The bundle spells the same operations at more length.
    fs.writeFileSync(
      path.join(dir, "spec", "bundle.yaml"),
      `${openapiWith(all)}\n# built from index.yaml\n`,
    );
    fs.writeFileSync(
      path.join(dir, "spec", "groups", "orders.yaml"),
      openapiWith(["/orders", "/orders/{id}"]),
    );

    const report = await offered();

    expect(contractFiles(report)).toEqual([path.join("spec", "index.yaml")]);
    expect(
      report.coveredContracts?.map((entry) => [entry.because, entry.coveredBy]),
    ).toEqual([
      [
        `an OpenAPI document at ${path.join("spec", "bundle.yaml")}`,
        path.join("spec", "index.yaml"),
      ],
      [
        `an OpenAPI document at ${path.join("spec", "groups", "orders.yaml")}`,
        path.join("spec", "index.yaml"),
      ],
    ]);
    const printed = formatInitReport(report);
    expect(printed).toContain("Contracts another file already declares");
    expect(printed).not.toContain("spec/bundle.yaml -o");
  });

  it("offers one of two identical copies", async () => {
    const same = openapiWith(["/orders"]);
    fs.writeFileSync(path.join(dir, "spec", "openapi.yaml"), same);
    fs.writeFileSync(path.join(dir, "spec", "groups", "openapi.yaml"), same);

    expect(contractFiles(await offered())).toHaveLength(1);
  });

  it("offers both specs when one describes a shared operation differently", async () => {
    fs.writeFileSync(
      path.join(dir, "spec", "openapi.yaml"),
      openapiWith(["/orders", "/invoices"]),
    );
    fs.writeFileSync(
      path.join(dir, "spec", "groups", "served.yaml"),
      openapiWith(["/orders"]).replace("'200'", "'201'"),
    );

    expect(contractFiles(await offered())).toHaveLength(2);
  });

  it("offers both specs when each declares an operation the other lacks", async () => {
    fs.writeFileSync(
      path.join(dir, "spec", "orders.yaml"),
      openapiWith(["/health", "/orders"]),
    );
    fs.writeFileSync(
      path.join(dir, "spec", "groups", "invoices.yaml"),
      openapiWith(["/health", "/invoices"]),
    );

    expect(contractFiles(await offered())).toHaveLength(2);
  });
});

describe("a folder an extract would read nothing in", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-unread-folder-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("prints no extract when the tsconfig above leaves the folder out, and says why", () => {
    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({ include: ["shared/**/*.ts"] }),
    );
    fs.mkdirSync(path.join(dir, "shared"));
    fs.writeFileSync(
      path.join(dir, "shared", "money.ts"),
      "export const x = 1;",
    );
    const folder = path.join(dir, "plugins", "ledger");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(
      path.join(folder, "package.json"),
      JSON.stringify({ peerDependencies: { react: "^19.0.0" } }),
    );
    fs.writeFileSync(
      path.join(folder, "index.tsx"),
      "export const Ledger = () => <div />;",
    );
    const report: InitReport = {
      root: folder,
      tsconfig: null,
      suggestions: [
        {
          name: "react",
          packageName: "@suss/framework-react",
          because: "react in peerDependencies",
          kind: "framework",
          language: "typescript",
        },
      ],
      languages: ["typescript"],
    };

    const checked = withReadableCode(report);
    const printed = formatInitReport(checked, "plugins/ledger");

    expect(declaredPacks(checked)).toEqual([]);
    expect(checked.emptyExtracts).toEqual([
      {
        language: "typescript",
        packs: ["react"],
        reason: `an extract here reads through ${path.join("..", "..", "tsconfig.json")}, which doesn't include any file in this folder`,
      },
    ]);
    expect(printed).not.toContain("suss extract");
    expect(printed).toContain("Code left out");
    expect(printed).not.toContain("could not tell which packs");
  });

  it("keeps the extract when the tsconfig above includes the folder", () => {
    fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({}));
    const folder = path.join(dir, "plugins", "ledger");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "index.ts"), "export const x = 1;");
    const report: InitReport = {
      root: folder,
      tsconfig: null,
      suggestions: [
        {
          name: "express",
          packageName: "@suss/framework-express",
          because: "express in dependencies",
          kind: "framework",
          language: "typescript",
        },
      ],
    };

    expect(withReadableCode(report)).toEqual(report);
  });

  it("says so when the folder's own tsconfig lists no source", () => {
    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({ files: ["package.json"] }),
    );
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "index.ts"), "export {};");
    const report: InitReport = {
      root: dir,
      tsconfig: path.join(dir, "tsconfig.json"),
      suggestions: [
        {
          name: "axios",
          packageName: "@suss/client-axios",
          because: "axios in dependencies",
          kind: "client",
          language: "typescript",
        },
      ],
    };

    expect(withReadableCode(report).emptyExtracts?.[0]?.reason).toBe(
      "tsconfig.json here doesn't include any source file",
    );
  });

  it("skips an assets-only wrangler.jsonc with no main script during init", async () => {
    fs.writeFileSync(
      path.join(dir, "wrangler.jsonc"),
      JSON.stringify({ name: "site", assets: { directory: "./dist" } }),
    );
    const report = await inspectProject(dir);
    expect(report.suggestions.filter((s) => s.name === "wrangler")).toEqual([]);
  });

  it("suggests wrangler when main is set or the file cannot be parsed", async () => {
    fs.writeFileSync(
      path.join(dir, "wrangler.jsonc"),
      JSON.stringify({
        name: "worker",
        main: "src/index.ts",
        assets: { directory: "./dist" },
      }),
    );
    expect(
      (await inspectProject(dir)).suggestions.filter(
        (s) => s.name === "wrangler",
      ),
    ).toHaveLength(1);

    fs.writeFileSync(path.join(dir, "wrangler.jsonc"), "not-an-object");
    expect(
      (await inspectProject(dir)).suggestions.filter(
        (s) => s.name === "wrangler",
      ),
    ).toHaveLength(1);
  });
});
