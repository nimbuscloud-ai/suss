/**
 * byteCheckInputs.mjs: what `npm run byte-check` extracts with each build.
 *
 * Every directory under fixtures/ has at least one input here, with the
 * packs and options its tests use, and the harness refuses to run when a
 * fixture is missing. A test that builds its pack in memory gets the
 * closest CLI form. Arguments are relative to the input's base: this
 * checkout for a fixture, the main build's checkout for a suss package,
 * and the clone for a field app. `withConfig` writes a pack's options to
 * a file and passes `-f pack=<file>` in its place. The CLI reads a path
 * inside a config file against the file's own directory, so a path
 * option is written as `inBase(p)` and made absolute.
 */

/** A path inside a pack config, resolved against the input's base. */
export function inBase(relative) {
  return { inBase: relative };
}

/** A pack whose options the harness writes to a config file. */
export function withConfig(pack, options) {
  return { pack, options };
}

/**
 * A tsconfig over one directory of JavaScript, for an app whose own
 * tsconfig leaves that directory out. The harness writes it to a file.
 */
export function withTsconfig(directory) {
  return {
    tsconfig: {
      compilerOptions: {
        allowJs: true,
        module: "commonjs",
        moduleResolution: "node10",
        target: "es2022",
        esModuleInterop: true,
        noEmit: true,
      },
      include: [inBase(directory)],
    },
  };
}

const POSTGRES = { storageSystem: "postgresql" };

function dir(location) {
  return ["--dir", location];
}

function project(tsconfig) {
  return ["-p", tsconfig];
}

function lang(language) {
  return ["--lang", language];
}

function packs(...specs) {
  return specs.flatMap((spec) => ["-f", spec]);
}

/** An input named after its fixture, or after a project inside it. */
function fixture(name, args, more = {}) {
  return { name: `fixtures/${name}`, group: "fixtures", args, ...more };
}

function contract(name, from, spec) {
  return fixture(name, ["--from", from, spec], { command: "contract" });
}

const COMPAT_CASES = [
  "ts-esm",
  "js-esm",
  "cjs",
  "extended-tsconfig",
  "bundler",
  "path-alias",
  "separate-dts",
  "untyped-external",
];

const PYTHON_SOURCE_ROOTS = [
  "hatch",
  "plain-src",
  "poetry",
  "setuptools-find",
  "setuptools-package-dir",
  "unreadable-toml",
];

// The typed path needs the generated client. Generating writes into
// node_modules/.prisma and a gitignored folder, outside the tracked tree.
function prismaGenerate(schema) {
  return ["npx", "prisma", "generate", `--schema=${schema}`, "--no-hints"];
}

/**
 * The rails pack, over a Rails layout's app/ and config/routes.rb, with
 * any more options the app needs, such as `engineRoots`.
 */
function railsIn(root, more = {}) {
  return withConfig("rails", {
    root: inBase(`${root}/app`),
    routesFile: inBase(`${root}/config/routes.rb`),
    ...more,
  });
}

/** A Rails app read the way the first run reads one, with this rails pack. */
function railsApp(rails) {
  return [
    ...lang("ruby"),
    ...packs(
      rails,
      "net-http",
      "pg-ruby",
      withConfig("activerecord", POSTGRES),
    ),
  ];
}

export const FIXTURE_INPUTS = [
  fixture("apollo", [...dir("fixtures/apollo"), ...packs("apollo")]),
  fixture("apollo-client", [
    ...dir("fixtures/apollo-client"),
    ...packs("apollo-client"),
  ]),
  ...[
    "dangling-fragment",
    "registry-configured",
    "codegen-composed",
    "wrapped-hooks",
  ].map((sub) =>
    fixture(`apollo-client/${sub}`, [
      ...dir(`fixtures/apollo-client/${sub}`),
      ...packs("apollo-client"),
    ]),
  ),
  contract("appsync", "appsync", "fixtures/appsync/petstore.yaml"),
  ...["external-schema", "list-form", "nested-stack", "serverless"].map((sub) =>
    contract(
      `appsync/${sub}`,
      "appsync",
      `fixtures/appsync/${sub}/template.yaml`,
    ),
  ),
  // One AppSync field per language, each routed to a Lambda.
  contract(
    "appsync-lambda",
    "appsync",
    "fixtures/appsync-lambda/template.yaml",
  ),
  fixture("appsync-lambda/typescript", [
    ...project("fixtures/appsync-lambda/tsconfig.json"),
    ...packs("aws-lambda"),
  ]),
  fixture("appsync-lambda/python", [
    ...lang("python"),
    ...dir("fixtures/appsync-lambda"),
    ...packs("aws-lambda-python"),
  ]),
  fixture("appsync-lambda/ruby", [
    ...lang("ruby"),
    ...dir("fixtures/appsync-lambda"),
    ...packs("aws-lambda-ruby"),
  ]),
  fixture("aws-alb", [
    ...project("fixtures/aws-alb/tsconfig.json"),
    ...packs("express", "fetch"),
  ]),
  fixture("aws-config-stores", [
    ...dir("fixtures/aws-config-stores"),
    ...packs("aws-lambda", "aws-secrets-manager", "aws-ssm"),
  ]),
  fixture("aws-eventbridge", [
    ...project("fixtures/aws-eventbridge/tsconfig.json"),
    ...packs("aws-lambda", "aws-eventbridge"),
  ]),
  fixture("aws-eventbridge-unions", [
    ...project("fixtures/aws-eventbridge-unions/tsconfig.json"),
    ...packs("aws-lambda", "aws-eventbridge"),
  ]),
  fixture("aws-template-wiring", [
    ...project("fixtures/aws-template-wiring/tsconfig.json"),
    ...packs("aws-lambda", "aws-eventbridge"),
  ]),
  // aws-sqs too, so the SQS receive in its helper is read.
  fixture("aws-lambda", [
    ...dir("fixtures/aws-lambda"),
    ...packs("aws-lambda", "aws-sqs", "node"),
  ]),
  fixture("aws-nested-stacks", [
    ...dir("fixtures/aws-nested-stacks"),
    ...packs("aws-lambda"),
  ]),
  fixture("aws-sns", [
    ...project("fixtures/aws-sns/tsconfig.json"),
    ...packs("aws-lambda", "aws-sns"),
  ]),
  fixture("aws-sqs", [
    ...project("fixtures/aws-sqs/tsconfig.json"),
    ...packs("aws-lambda", "aws-sqs"),
  ]),
  fixture("aws-sqs-consumers", [
    ...project("fixtures/aws-sqs-consumers/tsconfig.json"),
    ...packs("aws-lambda", "aws-sqs"),
  ]),
  fixture("aws-stub-producer", [
    ...project("fixtures/aws-stub-producer/tsconfig.json"),
    ...packs("aws-lambda", "aws-sqs", "aws-eventbridge"),
  ]),
  fixture("axios", [...dir("fixtures/axios"), ...packs("axios")]),
  fixture("axios/generated-sdk", [
    ...dir("fixtures/axios/generated-sdk"),
    ...packs("axios"),
  ]),
  fixture("body-field-guards", [
    ...dir("fixtures/body-field-guards"),
    ...packs("nextjs", "fetch"),
  ]),
  fixture("branch-picked-request", [
    ...dir("fixtures/branch-picked-request"),
    ...packs("fetch"),
  ]),
  fixture("branch-picked-request-python", [
    ...lang("python"),
    ...dir("fixtures/branch-picked-request-python"),
    ...packs("requests"),
  ]),
  fixture("branch-picked-request-ruby", [
    ...lang("ruby"),
    ...dir("fixtures/branch-picked-request-ruby"),
    ...packs("faraday"),
  ]),
  fixture("cloudflare-worker-stores", [
    ...dir("fixtures/cloudflare-worker-stores"),
    ...packs(
      withConfig("cloudflare-workers", { scriptName: "edge-cache" }),
      "aws-dynamodb",
    ),
  ]),
  fixture("cloudflare-worker-triggers", [
    ...project("fixtures/cloudflare-worker-triggers/tsconfig.json"),
    ...packs(
      "cloudflare-workers=fixtures/cloudflare-worker-triggers/suss.cloudflare-workers.json",
    ),
  ]),
  fixture("cloudflare-worker-triggers/typed", [
    ...project("fixtures/cloudflare-worker-triggers/typed/tsconfig.json"),
    ...packs("cloudflare-workers"),
  ]),
  fixture("commonjs-app", [
    ...dir("fixtures/commonjs-app"),
    ...packs("express", "axios", "aws-lambda", "node"),
  ]),
  ...COMPAT_CASES.map((sub) =>
    fixture(`compat/${sub}`, [
      ...project(`fixtures/compat/${sub}/tsconfig.json`),
      ...packs("aws-lambda"),
    ]),
  ),
  fixture("compat/no-tsconfig", [
    ...dir("fixtures/compat/no-tsconfig"),
    ...packs("aws-lambda"),
  ]),
  // Adapter tests read this with no pack. The node pack applies to every
  // file, so the run summarizes each exported function.
  fixture("conditions", [...dir("fixtures/conditions"), ...packs("node")]),
  fixture("covered-by-minitest", [
    ...lang("ruby"),
    ...dir("fixtures/covered-by-minitest"),
    ...packs("minitest"),
    "--intent",
    "fixtures/covered-by-minitest/intent",
  ]),
  fixture("covered-by-pytest", [
    ...lang("python"),
    ...dir("fixtures/covered-by-pytest"),
    ...packs("pytest"),
    "--intent",
    "fixtures/covered-by-pytest/intent",
  ]),
  fixture("covered-by-vitest", [
    ...project("fixtures/covered-by-vitest/tsconfig.json"),
    ...packs("vitest"),
    "--intent",
    "fixtures/covered-by-vitest/intent",
  ]),
  // The same project with every test file read, the ones the PRD does not
  // list among them: cases in a loop, a callback and a helper, per row,
  // under a skipped group, with globals, and a file's own `test`.
  fixture("covered-by-vitest/every-test", [
    ...project("fixtures/covered-by-vitest/tsconfig.json"),
    ...packs("vitest"),
  ]),
  fixture("covered-by-rspec", [
    ...lang("ruby"),
    ...dir("fixtures/covered-by-rspec"),
    ...packs("rspec"),
    "--intent",
    "fixtures/covered-by-rspec/intent",
  ]),
  fixture("declaration-positions-ruby", [
    ...lang("ruby"),
    ...dir("fixtures/declaration-positions-ruby"),
    ...packs(
      withConfig("graphql-ruby", {
        root: inBase("fixtures/declaration-positions-ruby/app/graphql"),
      }),
      withConfig("activerecord", POSTGRES),
    ),
  ]),
  // The tests read this with a package-exports pack built in memory; -f node
  // is the nearest CLI form.
  fixture("dispatch-edges", [
    ...project("fixtures/dispatch-edges/tsconfig.json"),
    ...packs("node"),
  ]),
  fixture("dispatch-edges-python", [
    ...lang("python"),
    ...dir("fixtures/dispatch-edges-python"),
    ...packs("fastapi"),
  ]),
  fixture("dispatch-edges-ruby", [
    ...lang("ruby"),
    ...dir("fixtures/dispatch-edges-ruby"),
    ...packs("rails"),
  ]),
  fixture("drizzle", [
    ...project("fixtures/drizzle/tsconfig.json"),
    ...packs("express", "drizzle"),
  ]),
  // The same again with the stub types moved out of the way, as a clone
  // with no dependencies installed is read, so no receiver is typed.
  fixture(
    "drizzle without node_modules",
    [
      ...project("fixtures/drizzle/tsconfig.json"),
      ...packs("express", "drizzle"),
    ],
    { hiding: ["fixtures/drizzle/node_modules"] },
  ),
  fixture("dynamodb-signed-request", [
    ...dir("fixtures/dynamodb-signed-request"),
    ...packs("express", "aws-dynamodb"),
  ]),
  fixture("effect-placement", [
    ...dir("fixtures/effect-placement"),
    ...packs("express", "aws-dynamodb"),
  ]),
  fixture("effect-placement-python", [
    ...lang("python"),
    ...dir("fixtures/effect-placement-python"),
    ...packs(
      "fastapi",
      "sqlmodel=fixtures/effect-placement-python/suss.sqlmodel.json",
    ),
  ]),
  fixture("effect-placement-ruby", [
    ...lang("ruby"),
    ...dir("fixtures/effect-placement-ruby"),
    ...packs(
      "rails=fixtures/effect-placement-ruby/suss.rails.json",
      "activerecord=fixtures/effect-placement-ruby/suss.activerecord.json",
    ),
  ]),
  fixture("express", [...dir("fixtures/express"), ...packs("express")]),
  fixture("express-admin-audit", [
    ...project("fixtures/express-admin-audit/tsconfig.json"),
    ...packs("express", "pg"),
  ]),
  fixture("express-helper-twice", [
    ...dir("fixtures/express-helper-twice"),
    ...packs("express"),
  ]),
  fixture("express-helpers", [
    ...dir("fixtures/express-helpers"),
    ...packs("express"),
  ]),
  fixture("express-tenant", [
    ...dir("fixtures/express-tenant"),
    ...packs("express", "pg"),
  ]),
  fixture("express-two-apps", [
    ...dir("fixtures/express-two-apps"),
    ...packs("express"),
  ]),
  fixture("fastapi-plain-returns", [
    ...lang("python"),
    ...dir("fixtures/fastapi-plain-returns"),
    ...packs("fastapi", "httpx"),
  ]),
  fixture("fastapi-tenant", [
    ...lang("python"),
    ...dir("fixtures/fastapi-tenant"),
    ...packs(
      "fastapi",
      "sqlalchemy=fixtures/fastapi-tenant/suss.sqlalchemy.json",
    ),
  ]),
  fixture("fastify", [...dir("fixtures/fastify"), ...packs("fastify")]),
  fixture("fetch", [...dir("fixtures/fetch"), ...packs("fetch")]),
  fixture("go-orders", [
    ...lang("go"),
    ...dir("fixtures/go-orders"),
    ...packs("go-net-http", "go-http", withConfig("database-sql", POSTGRES)),
  ]),
  contract(
    "graphql-documents",
    "graphql-documents",
    "fixtures/graphql-documents",
  ),
  fixture("graphql-two-endpoints", [
    ...dir("fixtures/graphql-two-endpoints"),
    ...packs("apollo-client=fixtures/graphql-two-endpoints/apollo.json"),
  ]),
  fixture("hey-api", [...dir("fixtures/hey-api"), ...packs("hey-api")]),
  fixture("hono", [...dir("fixtures/hono"), ...packs("hono")]),
  fixture("how-is-used-python", [
    ...lang("python"),
    ...dir("fixtures/how-is-used-python"),
    ...packs("fastapi", "celery", "httpx", withConfig("sqlalchemy", POSTGRES)),
  ]),
  fixture("how-is-used-ruby", [
    ...lang("ruby"),
    ...dir("fixtures/how-is-used-ruby"),
    ...packs(
      "activejob",
      railsIn("fixtures/how-is-used-ruby"),
      "net-http",
      withConfig("activerecord", POSTGRES),
    ),
  ]),
  fixture("how-is-used-typescript", [
    ...project("fixtures/how-is-used-typescript/tsconfig.json"),
    ...packs("express", "axios", "bullmq", "prisma", "node"),
  ]),
  fixture("hono-openapi", [...dir("fixtures/hono-openapi"), ...packs("hono")]),
  fixture("inherited-receiver", [
    ...dir("fixtures/inherited-receiver"),
    ...packs("express", "fetch"),
  ]),
  fixture("inherited-receiver-python", [
    ...lang("python"),
    ...dir("fixtures/inherited-receiver-python"),
    ...packs(
      "fastapi",
      "sqlmodel=fixtures/inherited-receiver-python/suss.sqlmodel.json",
    ),
  ]),
  fixture("inherited-receiver-ruby", [
    ...lang("ruby"),
    ...dir("fixtures/inherited-receiver-ruby"),
    ...packs(
      "rails=fixtures/inherited-receiver-ruby/suss.rails.json",
      "activerecord=fixtures/inherited-receiver-ruby/suss.activerecord.json",
    ),
  ]),
  fixture("lambda-invoke", [
    ...dir("fixtures/lambda-invoke"),
    ...packs("aws-lambda"),
  ]),
  fixture("message-payload-drift", [
    ...dir("fixtures/message-payload-drift"),
    ...packs("aws-lambda", "aws-sqs"),
  ]),
  fixture("missing-route-express", [
    ...project("fixtures/missing-route-express/tsconfig.json"),
    ...packs("express", "fetch"),
  ]),
  fixture("missing-route-fastapi/shop", [
    ...lang("python"),
    ...dir("fixtures/missing-route-fastapi/shop"),
    ...packs("fastapi"),
  ]),
  fixture("missing-route-fastapi/sync", [
    ...lang("python"),
    ...dir("fixtures/missing-route-fastapi/sync"),
    ...packs("httpx", "aws-lambda-python"),
  ]),
  fixture("missing-route-flask-restx/shop", [
    ...lang("python"),
    ...dir("fixtures/missing-route-flask-restx/shop"),
    ...packs("flask-restx"),
  ]),
  fixture("missing-route-flask-restx/web", [
    ...project("fixtures/missing-route-flask-restx/web/tsconfig.json"),
    ...packs("fetch"),
  ]),
  fixture("missing-route-nextjs", [
    ...project("fixtures/missing-route-nextjs/tsconfig.json"),
    ...packs("nextjs", "fetch"),
  ]),
  fixture("missing-route-rails", [
    ...lang("ruby"),
    ...dir("fixtures/missing-route-rails"),
    ...packs(railsIn("fixtures/missing-route-rails")),
  ]),
  fixture("missing-route-rails/web", [
    ...project("fixtures/missing-route-rails/web/tsconfig.json"),
    ...packs("fetch"),
  ]),
  fixture("modules-python", [
    ...dir("fixtures/modules-python"),
    ...packs("sqlalchemy=fixtures/modules-python/suss.sqlalchemy.json"),
  ]),
  fixture("modules-ruby", [
    ...dir("fixtures/modules-ruby"),
    ...packs("pg-ruby"),
  ]),
  fixture("modules-typescript", [
    ...dir("fixtures/modules-typescript/src"),
    ...packs("pg"),
  ]),
  fixture("mongoose", [
    ...project("fixtures/mongoose/tsconfig.json"),
    ...packs("mongoose"),
  ]),
  fixture("nestjs-graphql", [
    ...dir("fixtures/nestjs-graphql"),
    ...packs("nestjs-graphql"),
  ]),
  ...[
    "nestjs-rest",
    "nestjs-rest-app",
    "nestjs-rest-bootstrap",
    "nestjs-rest-declared",
    "nestjs-rest-fastify",
    "nestjs-rest-helpers",
    "nestjs-rest-res",
    "nestjs-rest-versioned/header",
    "nestjs-rest-versioned/off",
    "nestjs-rest-versioned/unread",
    "nestjs-rest-versioned/uri",
  ].map((name) =>
    fixture(name, [...dir(`fixtures/${name}`), ...packs("nestjs-rest")]),
  ),
  fixture("nextjs", [...dir("fixtures/nextjs"), ...packs("nextjs")]),
  fixture("orval", [...dir("fixtures/orval"), ...packs("axios", "fetch")]),
  fixture("node-runtime", [
    ...project("fixtures/node-runtime/tsconfig.json"),
    ...packs("express", "node"),
  ]),
  fixture("path-aliases", [
    ...project("fixtures/path-aliases/tsconfig.json"),
    ...packs("hono"),
  ]),
  fixture("per-construction-python", [
    ...lang("python"),
    ...dir("fixtures/per-construction-python"),
    ...packs(
      "fastapi",
      "sqlalchemy=fixtures/per-construction-python/suss.sqlalchemy.json",
    ),
  ]),
  fixture("per-site-client", [
    ...dir("fixtures/per-site-client"),
    ...packs("axios"),
  ]),
  fixture("per-site-client-python", [
    ...lang("python"),
    ...dir("fixtures/per-site-client-python"),
    ...packs("requests"),
  ]),
  fixture("per-site-client-ruby", [
    ...lang("ruby"),
    ...dir("fixtures/per-site-client-ruby"),
    ...packs("faraday"),
  ]),
  fixture("predicates", [...dir("fixtures/predicates"), ...packs("node")]),
  fixture(
    "prisma",
    [...project("fixtures/prisma/tsconfig.json"), ...packs("prisma")],
    { prepare: prismaGenerate("fixtures/prisma/schema.prisma") },
  ),
  fixture(
    "prisma-generated-client",
    [
      ...project("fixtures/prisma-generated-client/tsconfig.json"),
      ...packs("hono", "prisma"),
    ],
    {
      prepare: prismaGenerate("fixtures/prisma-generated-client/schema.prisma"),
    },
  ),
  // The acceptance journey reads this without `prisma generate`, so the
  // schema folder decides the storage system.
  fixture("prisma-multi-file", [
    ...project("fixtures/prisma-multi-file/tsconfig.json"),
    ...packs("express", "prisma"),
  ]),
  fixture(
    "prisma-module",
    [
      ...project("fixtures/prisma-module/tsconfig.json"),
      ...packs("hono", "prisma"),
    ],
    { prepare: prismaGenerate("fixtures/prisma/schema.prisma") },
  ),
  fixture("python-bigquery", [
    ...lang("python"),
    ...dir("fixtures/python-bigquery"),
    ...packs("bigquery-python"),
  ]),
  fixture("python-fastapi", [
    ...dir("fixtures/python-fastapi"),
    ...packs("fastapi"),
  ]),
  fixture("python-job", [
    ...lang("python"),
    ...dir("fixtures/python-job"),
    ...packs(withConfig("sqlalchemy", POSTGRES)),
  ]),
  ...PYTHON_SOURCE_ROOTS.map((sub) =>
    fixture(`python-source-roots/${sub}`, [
      ...dir(`fixtures/python-source-roots/${sub}`),
      ...packs("fastapi"),
    ]),
  ),
  fixture("python-typing-shapes", [
    ...lang("python"),
    ...dir("fixtures/python-typing-shapes"),
    ...packs("fastapi"),
  ]),
  fixture("python-webapp", [
    ...lang("python"),
    ...dir("fixtures/python-webapp"),
    ...packs("fastapi", "flask-restx"),
  ]),
  fixture("queue-consumer-closure", [
    ...project("fixtures/queue-consumer-closure/tsconfig.json"),
    ...packs("aws-lambda", "aws-sqs", "fetch"),
  ]),
  fixture("queue-consumer-closure-python", [
    ...lang("python"),
    ...dir("fixtures/queue-consumer-closure-python"),
    ...packs("requests", "aws-lambda-python"),
  ]),
  fixture("queue-consumer-closure-ruby", [
    ...lang("ruby"),
    ...dir("fixtures/queue-consumer-closure-ruby"),
    ...packs("faraday", "aws-lambda-ruby"),
  ]),
  fixture("queue-consumer-store", [
    ...dir("fixtures/queue-consumer-store"),
    ...packs("aws-lambda", "aws-sqs", "aws-dynamodb"),
  ]),
  fixture("rails-graphql-app", [
    ...lang("ruby"),
    ...dir("fixtures/rails-graphql-app"),
    ...packs(
      withConfig("graphql-ruby", {
        root: inBase("fixtures/rails-graphql-app/app/graphql"),
      }),
      railsIn("fixtures/rails-graphql-app"),
      withConfig("activerecord", POSTGRES),
    ),
  ]),
  fixture("rails-status-symbols", [
    ...lang("ruby"),
    ...dir("fixtures/rails-status-symbols"),
    ...packs("rails=fixtures/rails-status-symbols/suss.rails.json"),
  ]),
  fixture("rails-status-symbols/client", [
    ...dir("fixtures/rails-status-symbols/client"),
    ...packs("fetch"),
  ]),
  fixture("rails-tenant", [
    ...lang("ruby"),
    ...dir("fixtures/rails-tenant"),
    ...packs(
      "rails=fixtures/rails-tenant/suss.rails.json",
      "activerecord=fixtures/rails-tenant/suss.activerecord.json",
    ),
  ]),
  fixture("react", [...dir("fixtures/react"), ...packs("react")]),
  fixture("react-query", [
    ...project("fixtures/react-query/tsconfig.json"),
    ...packs("react", "react-query", "fetch"),
  ]),
  fixture("react-router", [
    ...dir("fixtures/react-router"),
    ...packs("react-router"),
  ]),
  fixture("request-method-keyword-python", [
    ...lang("python"),
    ...dir("fixtures/request-method-keyword-python"),
    ...packs("requests"),
  ]),
  fixture("request-method-keyword-ruby", [
    ...lang("ruby"),
    ...dir("fixtures/request-method-keyword-ruby"),
    ...packs("net-http", "faraday"),
  ]),
  fixture("request-method-parameter", [
    ...dir("fixtures/request-method-parameter"),
    ...packs("express", "fetch", "axios"),
  ]),
  fixture("request-method-parameter-python", [
    ...lang("python"),
    ...dir("fixtures/request-method-parameter-python"),
    ...packs("requests", "httpx", "aiohttp"),
  ]),
  fixture("request-method-parameter-ruby", [
    ...lang("ruby"),
    ...dir("fixtures/request-method-parameter-ruby"),
    ...packs("net-http", "faraday"),
  ]),
  fixture("route-callers-python", [
    ...lang("python"),
    ...dir("fixtures/route-callers-python"),
    ...packs("fastapi", "httpx"),
  ]),
  fixture("route-callers-ruby", [
    ...lang("ruby"),
    ...dir("fixtures/route-callers-ruby"),
    ...packs(railsIn("fixtures/route-callers-ruby"), "net-http"),
  ]),
  fixture("route-callers-typescript", [
    ...project("fixtures/route-callers-typescript/tsconfig.json"),
    ...packs("express", "fetch"),
  ]),
  // The pack's tests read one file's effects directly. From the CLI the
  // rails pack finds the controller actions that reach them.
  fixture("ruby-bigquery", [
    ...lang("ruby"),
    ...dir("fixtures/ruby-bigquery"),
    ...packs(railsIn("fixtures/ruby-bigquery"), "bigquery-ruby"),
  ]),
  fixture("ruby-jobs", [
    ...lang("ruby"),
    ...dir("fixtures/ruby-jobs"),
    ...packs(
      railsIn("fixtures/ruby-jobs"),
      withConfig("activerecord", POSTGRES),
      "activejob",
      "sidekiq",
    ),
  ]),
  fixture("ruby-graphql", [
    ...lang("ruby"),
    ...dir("fixtures/ruby-graphql"),
    ...packs(
      withConfig("graphql-ruby", {
        root: inBase("fixtures/ruby-graphql/app/graphql"),
      }),
    ),
  ]),
  fixture("ruby-graphql-resolvers", [
    ...lang("ruby"),
    ...dir("fixtures/ruby-graphql-resolvers"),
    ...packs(
      withConfig("graphql-ruby", {
        root: inBase("fixtures/ruby-graphql-resolvers/app/graphql"),
      }),
      withConfig("activerecord", POSTGRES),
    ),
  ]),
  fixture("ruby-concern-env", [
    ...lang("ruby"),
    ...dir("fixtures/ruby-concern-env"),
    ...packs("sidekiq"),
  ]),
  fixture("ruby-job", [
    ...lang("ruby"),
    ...dir("fixtures/ruby-job"),
    ...packs(withConfig("activerecord", POSTGRES)),
  ]),
  fixture("ruby-pg", [
    ...lang("ruby"),
    ...dir("fixtures/ruby-pg"),
    ...packs(railsIn("fixtures/ruby-pg"), "pg-ruby"),
  ]),
  fixture("ruby-rails", [
    ...lang("ruby"),
    ...dir("fixtures/ruby-rails"),
    ...packs(
      railsIn("fixtures/ruby-rails"),
      withConfig("activerecord", POSTGRES),
    ),
  ]),
  fixture("rust-orders", [
    ...lang("rust"),
    ...dir("fixtures/rust-orders"),
    ...packs("axum", "reqwest"),
  ]),
  ...[
    "runtime-config",
    "runtime-config-globals",
    "runtime-config-shared-code",
  ].map((name) =>
    fixture(name, [
      ...project(`fixtures/${name}/tsconfig.json`),
      ...packs("aws-lambda", "node"),
    ]),
  ),
  fixture("runtime-config-python", [
    ...lang("python"),
    ...dir("fixtures/runtime-config-python"),
    ...packs("fastapi"),
  ]),
  contract("schema-mirror", "prisma", "fixtures/schema-mirror/schema.prisma"),
  fixture("semantic-bridging", [
    ...dir("fixtures/semantic-bridging"),
    ...packs("ts-rest"),
  ]),
  contract("serverless", "serverless", "fixtures/serverless/serverless.yml"),
  // The aws-lambda pack finds these handlers from the service file.
  fixture("serverless/src", [
    ...project("fixtures/serverless/tsconfig.json"),
    ...packs("aws-lambda", "aws-sqs", "node"),
  ]),
  fixture("split-routes", [...dir("fixtures/split-routes"), ...packs("hono")]),
  contract(
    "storage-filters",
    "prisma",
    "fixtures/storage-filters/schema.prisma",
  ),
  fixture("storage-filters/python", [
    ...lang("python"),
    ...dir("fixtures/storage-filters/python"),
    ...packs(
      "fastapi",
      "sqlalchemy=fixtures/storage-filters/python/suss.sqlalchemy.json",
    ),
  ]),
  fixture("storage-filters/ruby", [
    ...lang("ruby"),
    ...dir("fixtures/storage-filters/ruby"),
    ...packs(
      "rails=fixtures/storage-filters/ruby/suss.rails.json",
      "activerecord=fixtures/storage-filters/ruby/suss.activerecord.json",
    ),
  ]),
  fixture("storage-wrapper", [
    ...dir("fixtures/storage-wrapper"),
    ...packs("aws-lambda", "aws-dynamodb"),
  ]),
  contract("storybook", "storybook", "fixtures/storybook"),
  contract("storybook-imports", "storybook", "fixtures/storybook-imports/src"),
  fixture("subject-positions", [
    ...dir("fixtures/subject-positions"),
    ...packs("express"),
  ]),
  fixture("subject-positions-python", [
    ...lang("python"),
    ...dir("fixtures/subject-positions-python"),
    ...packs("fastapi"),
  ]),
  fixture("subjects", [...dir("fixtures/subjects"), ...packs("node")]),
  fixture("supervisor-accounts", [
    ...project("fixtures/supervisor-accounts/tsconfig.json"),
    ...packs("aws-lambda", "fetch", "node"),
  ]),
  fixture("supervisor-listings", [
    ...lang("ruby"),
    ...dir("fixtures/supervisor-listings"),
    ...packs(
      "graphql-ruby=fixtures/supervisor-listings/suss.graphql-ruby.json",
    ),
  ]),
  fixture("supervisor-listings/client", [
    ...project("fixtures/supervisor-listings/tsconfig.json"),
    ...packs("apollo-client", "react"),
  ]),
  fixture("supervisor-orders", [
    ...project("fixtures/supervisor-orders/tsconfig.json"),
    ...packs("express", "fetch", "pg"),
  ]),
  fixture("terraform-stores", [
    ...dir("fixtures/terraform-stores"),
    ...packs("express", "gcs", "redis", "aws-s3"),
  ]),
  ...["ts-rest", "ts-rest-client", "ts-rest-composed"].map((name) =>
    fixture(name, [...dir(`fixtures/${name}`), ...packs("ts-rest")]),
  ),
  fixture("typeorm", [
    ...project("fixtures/typeorm/tsconfig.json"),
    ...packs("nestjs-rest", "typeorm"),
  ]),
  fixture("typescript-job", [
    ...dir("fixtures/typescript-job"),
    ...packs("pg"),
  ]),
  // The API package, read with its own tsconfig the way init writes it.
  fixture("typescript-monorepo", [
    ...project("fixtures/typescript-monorepo/packages/api/tsconfig.json"),
    ...packs("express"),
  ]),
  fixture("two-requests", [...dir("fixtures/two-requests"), ...packs("fetch")]),
  fixture("two-requests-python", [
    ...lang("python"),
    ...dir("fixtures/two-requests-python"),
    ...packs("requests"),
  ]),
  fixture("two-requests-ruby", [
    ...lang("ruby"),
    ...dir("fixtures/two-requests-ruby"),
    ...packs("faraday"),
  ]),
  fixture("unread-route-express", [
    ...project("fixtures/unread-route-express/tsconfig.json"),
    ...packs("express", "fetch"),
  ]),
  fixture("upstream-spec/express", [
    ...dir("fixtures/upstream-spec/express"),
    ...packs("express", "fetch"),
  ]),
  fixture("upstream-spec/fastapi", [
    ...lang("python"),
    ...dir("fixtures/upstream-spec/fastapi"),
    ...packs("fastapi"),
  ]),
  fixture("upstream-spec/rails", [
    ...lang("ruby"),
    ...dir("fixtures/upstream-spec/rails"),
    ...packs(railsIn("fixtures/upstream-spec/rails")),
  ]),
  fixture("wrapped-routes", [
    ...dir("fixtures/wrapped-routes"),
    ...packs("hono"),
  ]),
  fixture("wrapped-routes-fastapi", [
    ...dir("fixtures/wrapped-routes-fastapi"),
    ...packs("fastapi"),
  ]),
  fixture("wrapped-routes-flask", [
    ...dir("fixtures/wrapped-routes-flask"),
    ...packs("flask-restx"),
  ]),
  fixture("wrapped-routes-nextjs", [
    ...dir("fixtures/wrapped-routes-nextjs"),
    ...packs("nextjs", "fetch"),
  ]),
  fixture("wrapped-set-timeout", [
    ...project("fixtures/wrapped-set-timeout/tsconfig.json"),
    ...packs("react", "express", "node", "fetch"),
  ]),
  fixture("wrapper-guards", [
    ...dir("fixtures/wrapper-guards"),
    ...packs("express"),
  ]),
  fixture("wrapper-guards-python", [
    ...lang("python"),
    ...dir("fixtures/wrapper-guards-python"),
    ...packs("fastapi"),
  ]),
  fixture("wrapper-guards-ruby", [
    ...lang("ruby"),
    ...dir("fixtures/wrapper-guards-ruby"),
    ...packs("rails"),
  ]),
  fixture("wrapper-request-method", [
    ...dir("fixtures/wrapper-request-method"),
    ...packs("fetch"),
  ]),
  fixture("wrapper-request-method-ruby", [
    ...lang("ruby"),
    ...dir("fixtures/wrapper-request-method-ruby"),
    ...packs("net-http"),
  ]),
];

/**
 * Six of suss's own packages, read from the main build's checkout, and
 * the checker's vitest tests, which no other input reads outside the
 * fixtures. One question about the TypeScript adapter needs more rows
 * than any question about the field apps, so a change to the value rules
 * can make suss slow there and nowhere else.
 */
export const SELF_INPUTS = [
  ...[
    "cli",
    "mcp",
    "checker",
    "datalog",
    "behavioral-ir",
    "adapter/typescript",
  ].map((pkg) => ({
    name: `@suss/${pkg.replace("/", "-")}`,
    group: "self",
    args: [
      ...project(`packages/${pkg}/tsconfig.json`),
      ...packs("package-exports", "node"),
    ],
  })),
  {
    name: "@suss/checker -f vitest",
    group: "self",
    args: [...project("packages/checker/tsconfig.json"), ...packs("vitest")],
  },
];

/**
 * The field apps every run reads, unless --quick. Each is read at its
 * tools/first-run/repos.json or libraryRepos.json commit, from a clone the first-run tool made,
 * with the packs and options the first run used.
 */
export const FIELD_INPUTS = [
  {
    name: "cal.com apps/web",
    group: "field",
    repo: "cal.com",
    args: [
      ...dir("apps/web"),
      ...packs("react-query", "nextjs", "react", "fetch", "node"),
    ],
  },
  {
    name: "dispatch",
    group: "field",
    repo: "dispatch",
    args: [
      ...lang("python"),
      ...packs(
        "fastapi",
        "aiohttp",
        "httpx",
        "requests",
        withConfig("sqlalchemy", POSTGRES),
      ),
    ],
  },
  {
    name: "mastodon",
    group: "field",
    repo: "mastodon",
    args: railsApp(railsIn(".")),
  },
];

/**
 * Rails apps beside the field one, each with routes files the rails pack
 * reads differently, and two of them again with the engines and plugin
 * files they keep in their own tree.
 */
const RAILS_APPS = [
  "chatwoot",
  "diaspora",
  "discourse",
  "forem",
  "lobsters",
  "loomio",
  "openproject",
].map((repo) => ({
  name: repo,
  group: "extra",
  repo,
  args: railsApp(railsIn(".")),
}));

/**
 * The story directories `suss init` lists in the apps that write
 * Storybook stories. Extraction never runs the storybook reader, so a
 * `contract` run over each is the only field input that reaches it.
 */
const STORY_DIRECTORIES = [
  ["formbricks", "packages/survey-ui/src/components"],
  ["ghost", "apps/shade/src"],
  ["ghost", "apps/signup-form/src"],
  ["n8n", "packages/frontend/@n8n/design-system/src"],
  ["n8n", "packages/frontend/editor-ui/src/features/shared/toolsConnection"],
  ["superset", "superset-frontend/src"],
  ["twenty", "packages/twenty-front/src"],
  ["twenty", "packages/twenty-front-component-renderer/src/__stories__"],
  ["twenty", "packages/twenty-ui/src"],
];

/**
 * Servers written in CommonJS, which the other inputs hardly have. One is
 * read twice, from its source and from the JavaScript compiled out of it,
 * and both should give the same routes.
 */
const COMMONJS_APPS = [
  {
    name: "commonjs-express",
    repo: "node-express-boilerplate",
    args: packs("express", "fetch", "mongoose", "node"),
  },
  {
    name: "commonjs-fastify",
    repo: "fastify-api",
    args: packs("fastify", "fetch", "mongoose", "node"),
  },
  {
    name: "commonjs-source",
    repo: "train-travel-api",
    args: [...dir("server/src"), ...packs("express", "fetch", "node")],
  },
  {
    name: "commonjs-compiled",
    repo: "train-travel-api",
    args: [
      ...project(withTsconfig("server/lib")),
      ...packs("express", "fetch", "node"),
    ],
  },
  {
    name: "commonjs-sockets",
    repo: "uptime-kuma",
    args: [
      ...project(withTsconfig("server")),
      ...packs("axios", "express", "pg", "redis", "fetch", "node"),
    ],
  },
  {
    name: "commonjs-forum",
    repo: "nodebb",
    args: packs("express", "pg", "redis", "fetch", "node"),
  },
  // Its own tsconfig lists only TypeScript files, and most of it isn't.
  {
    name: "commonjs-publishing",
    repo: "ghost",
    args: [
      ...project(withTsconfig("ghost/core/core")),
      ...packs("express", "hono", "fetch", "aws-s3", "node"),
    ],
  },
].map((input) => ({ ...input, group: "extra" }));

/**
 * Apps that each exercise one library no standard input reaches in the
 * field, which --extra adds to a run. The packs are the ones `suss init`
 * suggests for each. `--extra all --only storybook` reads the stories
 * alone.
 */
export const EXTRA_INPUTS = [
  {
    name: "drizzle",
    group: "extra",
    repo: "saas-starter",
    args: packs("nextjs", "react", "fetch", "drizzle", "node"),
  },
  // The packs the first run uses. The clone has no dependencies
  // installed, so every Prisma call matches by where its client was made,
  // and the same calls match on every machine.
  {
    name: "prisma",
    group: "extra",
    repo: "dub",
    args: [
      ...dir("apps/web"),
      ...packs("nextjs", "react", "fetch", "prisma", "node"),
    ],
  },
  // The client is generated into the project and imported through
  // baseUrl. Nothing runs the generator, so it matches by the schema's
  // `output`, and services reach it through a class that extends it.
  {
    name: "prisma-nestjs",
    group: "extra",
    repo: "hoppscotch",
    args: [
      ...dir("packages/hoppscotch-backend"),
      ...packs(
        "apollo",
        "nestjs-rest",
        "nestjs-graphql",
        "express",
        "fetch",
        "prisma",
        "pg",
        "node",
      ),
    ],
  },
  {
    name: "mongoose",
    group: "extra",
    repo: "saas",
    args: [
      ...dir("saas/api"),
      ...packs("express", "fetch", "mongoose", "node"),
    ],
  },
  {
    name: "sqs-sam",
    group: "extra",
    repo: "di-account-management-backend",
    args: [
      ...lang("typescript"),
      ...packs(
        "aws-lambda",
        "axios",
        "fetch",
        "aws-dynamodb",
        "aws-secrets-manager",
        "aws-sns",
        "aws-sqs",
        "node",
      ),
    ],
  },
  {
    name: "dynamodb",
    group: "extra",
    repo: "tooljet",
    args: [
      ...project("plugins/packages/dynamodb/tsconfig.json"),
      ...packs("aws-dynamodb"),
    ],
  },
  {
    name: "react-query",
    group: "extra",
    repo: "full-stack-fastapi-template",
    args: [
      ...dir("frontend"),
      ...packs("react-query", "react", "axios", "fetch", "node"),
    ],
  },
  // A desktop app whose main process passes its handlers from functions
  // nothing exports, called under a block at the top of the file, so a
  // parameter's value is read only through callers no export reaches.
  {
    name: "react-companion",
    group: "extra",
    repo: "twenty",
    args: [
      ...dir("packages/twenty-companion"),
      ...packs("react", "fetch", "node"),
    ],
  },
  // Two FastAPI apps beside the field one, for the SQLAlchemy and
  // SQLModel packs, with the packs `suss init` picks for each.
  {
    name: "sqlalchemy",
    group: "extra",
    repo: "mealie",
    args: [
      ...lang("python"),
      ...packs(
        "fastapi",
        "httpx",
        "requests",
        withConfig("sqlalchemy", POSTGRES),
      ),
    ],
  },
  // The same app with its tests, the smallest whose pytest suite reads in
  // full. No other input runs the pytest pack outside the fixtures.
  {
    name: "pytest",
    group: "extra",
    repo: "mealie",
    args: [
      ...lang("python"),
      ...packs(
        "fastapi",
        "httpx",
        "requests",
        withConfig("sqlalchemy", POSTGRES),
        "pytest",
      ),
    ],
  },
  // A TypeScript package's vitest tests, about half of them written with
  // vitest's globals. No other input runs the vitest pack outside the
  // fixtures and suss's own checker.
  {
    name: "vitest",
    group: "extra",
    repo: "twenty",
    args: [...dir("packages/twenty-sdk"), ...packs("vitest")],
  },
  // The one Rails app among the clones that writes Minitest, read with
  // its tests. No other input runs the minitest pack outside the fixtures.
  {
    name: "minitest",
    group: "extra",
    repo: "loomio",
    args: [...railsApp(railsIn(".")), ...packs("minitest")],
  },
  // The smallest Rails app among the clones whose RSpec suite reads in
  // full, with its specs and shared examples. No other input runs the
  // rspec pack outside the fixtures.
  {
    name: "rspec",
    group: "extra",
    repo: "lobsters",
    args: [...railsApp(railsIn(".")), ...packs("rspec")],
  },
  {
    name: "sqlmodel",
    group: "extra",
    repo: "full-stack-fastapi-template",
    args: [
      ...dir("backend"),
      ...lang("python"),
      ...packs("fastapi", "httpx", withConfig("sqlmodel", POSTGRES)),
    ],
  },
  // The packs `suss init` picks, since only the NestJS packs make the
  // services that call TypeORM into units. CONTRIBUTING.md says why the
  // clone needs its dependencies installed.
  {
    name: "twenty-server",
    group: "extra",
    repo: "twenty",
    args: [
      ...dir("packages/twenty-server"),
      ...packs(
        "nestjs-rest",
        "nestjs-graphql",
        "bullmq",
        "express",
        "react",
        "aws-lambda",
        "axios",
        "fetch",
        "aws-s3",
        withConfig("typeorm", POSTGRES),
        "redis",
        "pg",
        "node",
      ),
    ],
  },
  // A Next.js site deployed to Cloudflare, which `suss init` gives the
  // Workers pack. Its Worker entrypoint is generated at build time, so
  // the pack finds nothing, and the input checks that it adds nothing.
  {
    name: "twenty-website",
    group: "extra",
    repo: "twenty",
    args: [
      ...dir("packages/twenty-website"),
      ...packs("nextjs", "react", "cloudflare-workers", "fetch", "node"),
    ],
  },
  // Two Node apps for the runtime reads: between them destructured reads,
  // reads through a helper, reads with no name, import.meta and
  // process.exitCode, which the two servers below have little of.
  {
    name: "formbricks-web",
    group: "extra",
    repo: "formbricks",
    args: [...dir("apps/web"), ...packs("nextjs", "react", "fetch", "node")],
  },
  {
    name: "n8n-cli",
    group: "extra",
    repo: "n8n",
    args: [...dir("packages/cli"), ...packs("express", "fetch", "node")],
  },
  // A NestJS server read without its dependencies, for its stream writes.
  // CONTRIBUTING.md says why it doesn't record a TypeORM access.
  {
    name: "tooljet-server",
    group: "extra",
    repo: "tooljet",
    args: [
      ...dir("server"),
      ...lang("typescript"),
      ...packs(
        "nestjs-rest",
        "nestjs-microservices",
        "fetch",
        withConfig("typeorm", POSTGRES),
        "redis",
        "pg",
        "node",
      ),
    ],
  },
  ...RAILS_APPS,
  ...COMMONJS_APPS,
  {
    name: "openproject-engines",
    group: "extra",
    repo: "openproject",
    args: railsApp(railsIn(".", { engineRoots: [inBase("modules/*")] })),
  },
  {
    name: "discourse-plugins",
    group: "extra",
    repo: "discourse",
    args: railsApp(
      railsIn(".", {
        engineRoots: [inBase("plugins/*")],
        routesFiles: [inBase("plugins/*/plugin.rb")],
      }),
    ),
  },
  ...STORY_DIRECTORIES.map(([repo, directory]) => ({
    name: `storybook ${repo} ${directory}`,
    group: "extra",
    repo,
    command: "contract",
    args: ["--from", "storybook", directory],
  })),
  // Two React frontends beside the desktop app above: a Remix app with the
  // packs `suss init` picks, and the largest frontend, last because it
  // takes longest.
  {
    name: "react-remix",
    group: "extra",
    repo: "documenso",
    args: [
      ...dir("apps/remix"),
      ...packs(
        "react-query",
        "hono",
        "react",
        "react-router",
        "fetch",
        "aws-s3",
        "redis",
        "pg",
        "prisma",
        "node",
      ),
    ],
  },
  {
    name: "react-front",
    group: "extra",
    repo: "twenty",
    args: [
      ...dir("packages/twenty-front"),
      ...packs("react", "react-router", "apollo-client", "fetch", "node"),
    ],
  },
];
