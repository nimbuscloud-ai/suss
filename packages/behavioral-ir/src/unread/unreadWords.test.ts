import { describe, expect, it } from "vitest";

import {
  describeJavaScriptLeftOut,
  describeJavaScriptRead,
  isJavaScriptReadLine,
  isUnreadShown,
  UNREAD_FINDING_WORDS,
  UNREAD_WORDS,
  unreadClause,
  unreadLine,
} from "./unreadWords.js";

import type { UnreadKind, UnreadPart, UnreadPartOf } from "./unreadRecord.js";

const api = { directory: "services/api", sides: [] };

interface Worded<K extends UnreadKind> {
  part: UnreadPartOf<K>;
  line: string;
  clause: string;
}

/** Every kind, so adding one means writing its words out here and reading them. */
const WORDED: { [K in UnreadKind]: Array<Worded<K>> } = {
  readFailed: [
    {
      part: {
        kind: "readFailed",
        ...api,
        command: "suss extract --lang python --dir services/api -f fastapi",
        reason: "ran out of its 4096 MB heap",
      },
      line: "services/api: what `suss extract --lang python --dir services/api -f fastapi` would have read, because it ran out of its 4096 MB heap. Run that command by itself to see the whole error, and fix what it says.",
      clause:
        "suss didn't read what `suss extract --lang python --dir services/api -f fastapi` would have read in services/api, because it ran out of its 4096 MB heap",
    },
    {
      part: {
        kind: "readFailed",
        directory: ".",
        sides: [],
        command: "suss extract --lang ruby",
        reason: "was stopped after 20 minutes, the time limit for one read",
        remedy:
          "Pass --read-timeout with more minutes to give it longer, or 0 for no limit.",
      },
      line: "the project root: what `suss extract --lang ruby` would have read, because it was stopped after 20 minutes, the time limit for one read. Pass --read-timeout with more minutes to give it longer, or 0 for no limit.",
      clause:
        "suss didn't read what `suss extract --lang ruby` would have read in the project root, because it was stopped after 20 minutes, the time limit for one read",
    },
  ],
  packNeedsConfig: [
    {
      part: {
        kind: "packNeedsConfig",
        ...api,
        pack: "sqlalchemy",
        option: "storageSystem",
        example: '{"storageSystem":"postgresql"}',
      },
      line: `services/api: what the sqlalchemy pack would read, because its storageSystem option isn't set. Write a JSON file such as {"storageSystem":"postgresql"}, pass it to the extract as -f sqlalchemy=<config.json>, and read the project again.`,
      clause:
        "suss didn't read what the sqlalchemy pack would read in services/api, because its storageSystem option isn't set",
    },
  ],
  packPathMissing: [
    {
      part: {
        kind: "packPathMissing",
        ...api,
        pack: "prisma",
        option: "schemaPath",
        value: "./schema.prisma",
        configFile: "/repo/suss.prisma.json",
        resolved: "/repo/schema.prisma",
        inProject: "db/schema.prisma",
      },
      line: "services/api: what the prisma pack would read through schemaPath, because schemaPath is ./schema.prisma in /repo/suss.prisma.json, and that path doesn't exist. Set schemaPath to db/schema.prisma in the config file, or move the config file into the project.",
      clause:
        "suss didn't read what the prisma pack would read through schemaPath in services/api, because schemaPath is ./schema.prisma in /repo/suss.prisma.json, and that path doesn't exist",
    },
    {
      part: {
        kind: "packPathMissing",
        ...api,
        pack: "prisma",
        option: "schemaPath",
        value: "./schema.prisma",
        configFile: "/repo/suss.prisma.json",
        resolved: "/repo/schema.prisma",
      },
      line: "services/api: what the prisma pack would read through schemaPath, because schemaPath is ./schema.prisma in /repo/suss.prisma.json, and that path doesn't exist. Set schemaPath to an absolute path, or move the config file into the project.",
      clause:
        "suss didn't read what the prisma pack would read through schemaPath in services/api, because schemaPath is ./schema.prisma in /repo/suss.prisma.json, and that path doesn't exist",
    },
  ],
  tsconfigPartlyRead: [
    {
      part: {
        kind: "tsconfigPartlyRead",
        ...api,
        file: "/repo/tsconfig.json",
        extends: "@acme/tsconfig",
        message: "File '@acme/tsconfig' not found.",
      },
      line: "/repo/tsconfig.json: the options it takes from @acme/tsconfig, because that doesn't resolve here. Install the project's dependencies, or point extends at a file that exists.",
      clause:
        "suss didn't read the options /repo/tsconfig.json takes from @acme/tsconfig, because that doesn't resolve here",
    },
    {
      part: {
        kind: "tsconfigPartlyRead",
        ...api,
        file: "/repo/tsconfig.json",
        message: "Unknown compiler option 'erasableSyntaxOnly'.",
      },
      line: "/repo/tsconfig.json: some of its options, because TypeScript says: Unknown compiler option 'erasableSyntaxOnly'. Fix the tsconfig so TypeScript reads it without an error. An option newer than the TypeScript suss reads with is suss's limitation, and worth reporting.",
      clause:
        "suss didn't read some of the options in /repo/tsconfig.json, because TypeScript says: Unknown compiler option 'erasableSyntaxOnly'",
    },
  ],
  javascriptLeftOut: [
    {
      part: {
        kind: "javascriptLeftOut",
        ...api,
        tsconfig: "services/api/tsconfig.json",
        included: 12,
        count: 1324,
        example: "services/api/server.js",
        entry: "app",
      },
      line: "services/api: 1,324 JavaScript files, such as services/api/server.js, which package.json points to, because services/api/tsconfig.json doesn't include them. To read JavaScript too, set `allowJs` in that tsconfig and add the files to its `include`, or pass `suss extract` a tsconfig that does with -p.",
      clause:
        "suss didn't read 1,324 JavaScript files in services/api, such as services/api/server.js, which package.json points to, because services/api/tsconfig.json doesn't include them",
    },
    {
      part: {
        kind: "javascriptLeftOut",
        directory: ".",
        sides: [],
        tsconfig: "tsconfig.json",
        included: 12,
        count: 1,
        example: "setup.js",
      },
      line: "the project root: 1 JavaScript file, setup.js, because tsconfig.json doesn't include it. To read JavaScript too, set `allowJs` in that tsconfig and add the files to its `include`, or pass `suss extract` a tsconfig that does with -p.",
      clause:
        "suss didn't read 1 JavaScript file in the project root, setup.js, because tsconfig.json doesn't include it",
    },
  ],
  sourceOutsideProjects: [
    {
      part: {
        kind: "sourceOutsideProjects",
        directory: ".",
        language: "python",
        sides: [],
        projects: ["install"],
        count: 1324,
        example: "shop/server.py",
        serves: { pack: "fastapi", file: "shop/server.py" },
      },
      line: "the project root: 1,324 Python source files outside install, such as shop/server.py, because suss reads a folder that has a manifest by itself. To read it too, add an entry for the root, with the packs it uses, to `read` in suss.json.",
      clause:
        "suss didn't read 1,324 Python source files outside install, such as shop/server.py, because suss reads a folder that has a manifest by itself",
    },
    {
      part: {
        kind: "sourceOutsideProjects",
        directory: ".",
        sides: [],
        projects: ["orders", "refunds"],
        count: 1,
        example: "shared/server.js",
      },
      line: "the project root: 1 source file outside orders and refunds, shared/server.js, because suss reads a folder that has a manifest by itself. To read it too, add an entry for the root, with the packs it uses, to `read` in suss.json.",
      clause:
        "suss didn't read 1 source file outside orders and refunds, shared/server.js, because suss reads a folder that has a manifest by itself",
    },
    {
      part: {
        kind: "sourceOutsideProjects",
        directory: ".",
        language: "ruby",
        sides: [],
        projects: ["orders", "refunds", "stock"],
        count: 30,
        example: "shared/clock.rb",
      },
      line: "the project root: 30 Ruby source files outside orders and 2 other folders with a manifest, such as shared/clock.rb, because suss reads a folder that has a manifest by itself. To read it too, add an entry for the root, with the packs it uses, to `read` in suss.json.",
      clause:
        "suss didn't read 30 Ruby source files outside orders and 2 other folders with a manifest, such as shared/clock.rb, because suss reads a folder that has a manifest by itself",
    },
  ],
  loadedFilesLeftOut: [
    {
      part: {
        kind: "loadedFilesLeftOut",
        ...api,
        files: ["src/app.ts"],
        tsconfig: "tsconfig.json",
        folder: "src/routes",
        count: 3,
        example: "src/routes/orders.ts",
      },
      line: "src/app.ts: 3 files of src/routes that it loads, such as src/routes/orders.ts, because tsconfig.json doesn't include them. To read them too, make that tsconfig include them, or pass `suss extract` another one with -p.",
      clause:
        "suss didn't read 3 files of src/routes that src/app.ts loads, such as src/routes/orders.ts, because tsconfig.json doesn't include them",
    },
    {
      part: {
        kind: "loadedFilesLeftOut",
        ...api,
        files: ["src/app.ts"],
        tsconfig: "tsconfig.json",
        folder: ".",
        count: 1,
        example: "routes.js",
      },
      line: "src/app.ts: 1 file of the project root that it loads, routes.js, because tsconfig.json doesn't include it. To read it too, set `allowJs` in that tsconfig and make it include it, or pass `suss extract` another one with -p.",
      clause:
        "suss didn't read 1 file of the project root that src/app.ts loads, routes.js, because tsconfig.json doesn't include it",
    },
  ],
  fileSkipped: [
    {
      part: {
        kind: "fileSkipped",
        ...api,
        files: ["src/orders.ts"],
        cause: "threw",
        message: "Cannot read properties of undefined (reading 'kind').",
      },
      line: "src/orders.ts: the whole file, because suss threw an error on it: Cannot read properties of undefined (reading 'kind'). This is a bug in suss, and worth reporting.",
      clause:
        "suss didn't read src/orders.ts, because suss threw an error on it: Cannot read properties of undefined (reading 'kind')",
    },
    {
      part: {
        kind: "fileSkipped",
        ...api,
        files: ["src/orders.ts"],
        cause: "notOpened",
        message: "permission denied",
      },
      line: "src/orders.ts: the whole file, because it couldn't be opened: permission denied.",
      clause:
        "suss didn't read src/orders.ts, because it couldn't be opened: permission denied",
    },
    {
      part: {
        kind: "fileSkipped",
        directory: "pgdata",
        sides: [],
        cause: "notListed",
        message: "permission denied",
      },
      line: "pgdata: the whole folder, because it couldn't be opened: permission denied.",
      clause:
        "suss didn't read pgdata, because it couldn't be opened: permission denied",
    },
  ],
  functionThrew: [
    {
      part: {
        kind: "functionThrew",
        ...api,
        files: ["src/orders.ts"],
        name: "sendReceipt",
        line: 12,
        missing: "body",
        message: "Debug Failure.",
      },
      line: "src/orders.ts:12: what sendReceipt does, because suss threw an error on it: Debug Failure. This is a bug in suss, and worth reporting.",
      clause:
        "suss didn't read what sendReceipt does at src/orders.ts:12, because suss threw an error on it: Debug Failure",
    },
    {
      part: {
        kind: "functionThrew",
        ...api,
        files: ["src/orders.ts"],
        name: "sendReceipt",
        line: 12,
        missing: "calls",
        message: "Debug Failure.",
      },
      line: "src/orders.ts:12: what sendReceipt calls, because suss threw an error on it: Debug Failure. This is a bug in suss, and worth reporting.",
      clause:
        "suss didn't read what sendReceipt calls at src/orders.ts:12, because suss threw an error on it: Debug Failure",
    },
  ],
  exportsUnread: [
    {
      part: { kind: "exportsUnread", ...api, files: ["src/barrel.ts"] },
      line: "src/barrel.ts: its exports, because TypeScript couldn't follow them.",
      clause:
        "suss didn't read the exports of src/barrel.ts, because TypeScript couldn't follow them",
    },
    {
      part: {
        kind: "exportsUnread",
        ...api,
        files: ["src/barrel.ts", "src/index.ts", "src/api.ts"],
      },
      line: "src/barrel.ts and 2 more files: their exports, because TypeScript couldn't follow them.",
      clause:
        "suss didn't read the exports of src/barrel.ts and 2 more files, because TypeScript couldn't follow them",
    },
    {
      part: {
        kind: "exportsUnread",
        ...api,
        files: ["src/barrel.ts", "src/index.ts"],
      },
      line: "src/barrel.ts and 1 more file: their exports, because TypeScript couldn't follow them.",
      clause:
        "suss didn't read the exports of src/barrel.ts and 1 more file, because TypeScript couldn't follow them",
    },
    {
      part: { kind: "exportsUnread", ...api },
      line: "services/api: their exports, because TypeScript couldn't follow them.",
      clause:
        "suss didn't read the exports of services/api, because TypeScript couldn't follow them",
    },
  ],
  packThrew: [
    {
      part: {
        kind: "packThrew",
        ...api,
        files: ["src/orders.ts"],
        pack: "express",
        hook: "invocationRecognizers",
        line: 12,
        message: "Cannot read properties of undefined (reading 'kind').",
      },
      line: "src/orders.ts:12: what the express pack would have read there, because its invocationRecognizers hook threw: Cannot read properties of undefined (reading 'kind'). This is a bug in the pack, and worth reporting.",
      clause:
        "suss didn't read what the express pack would have read at src/orders.ts:12, because its invocationRecognizers hook threw: Cannot read properties of undefined (reading 'kind')",
    },
    {
      part: {
        kind: "packThrew",
        ...api,
        pack: "express",
        hook: "projectHelpers",
        message: "Cannot read the project",
      },
      line: "services/api: what the express pack would have read there, because its projectHelpers hook threw: Cannot read the project. This is a bug in the pack, and worth reporting.",
      clause:
        "suss didn't read what the express pack would have read at services/api, because its projectHelpers hook threw: Cannot read the project",
    },
  ],
  helperUnmatched: [
    {
      part: {
        kind: "helperUnmatched",
        ...api,
        pack: "express",
        helper: "registerCrud from src/crud.ts",
      },
      line: "services/api: what registerCrud from src/crud.ts registers, because the express pack didn't match any call to it. This is a bug in suss, and worth reporting.",
      clause:
        "suss didn't read what registerCrud from src/crud.ts registers in services/api, because the express pack didn't match any call to it",
    },
  ],
  registrationUnread: [
    {
      part: {
        kind: "registrationUnread",
        ...api,
        files: ["src/app.ts"],
        pack: "fastify",
        written: "app.register",
        line: 22,
      },
      line: "src/app.ts:22: what app.register adds to the app, because the fastify pack couldn't read that call.",
      clause:
        "suss didn't read what app.register adds to the app at src/app.ts:22, because the fastify pack couldn't read that call",
    },
  ],
  handlerNotFound: [
    {
      part: {
        kind: "handlerNotFound",
        ...api,
        files: ["services/api/src/orders.js"],
        pack: "aws-lambda",
        manifest: "services/api/template.yaml",
        line: 12,
        handler: "src/orders.handler",
        reason: "noFunction",
      },
      line: "services/api/template.yaml:12: the function src/orders.handler, because suss didn't find it in services/api/src/orders.js. If the file has it, suss can't read the way it's made there, and that's worth reporting.",
      clause:
        "suss didn't read the function src/orders.handler at services/api/template.yaml:12, because suss didn't find it in services/api/src/orders.js",
    },
    {
      part: {
        kind: "handlerNotFound",
        ...api,
        files: ["services/api/scripts/nightly.js"],
        pack: "aws-lambda",
        manifest: "services/api/template.yaml",
        line: 20,
        handler: "scripts/nightly.run",
        reason: "notRead",
      },
      line: "services/api/template.yaml:20: the function scripts/nightly.run, because this read left services/api/scripts/nightly.js out. Add the file to what the read includes, unless a build writes it.",
      clause:
        "suss didn't read the function scripts/nightly.run at services/api/template.yaml:20, because this read left services/api/scripts/nightly.js out",
    },
    {
      part: {
        kind: "handlerNotFound",
        ...api,
        pack: "aws-lambda",
        manifest: "services/api/template.json",
        handler: "dist/orders.handler",
        reason: "noFile",
      },
      line: "services/api/template.json: the function dist/orders.handler, because there is no such file. If a build writes that file, suss can't tell which source it comes from.",
      clause:
        "suss didn't read the function dist/orders.handler at services/api/template.json, because there is no such file",
    },
  ],
  submoduleNotCheckedOut: [
    {
      part: {
        kind: "submoduleNotCheckedOut",
        directory: "vendor/billing",
        sides: [],
      },
      line: "vendor/billing: a submodule, because it isn't checked out. Run `git submodule update --init` and read the project again.",
      clause:
        "suss didn't read the submodule vendor/billing, because it isn't checked out",
    },
  ],
  projectNotRead: [
    {
      part: {
        kind: "projectNotRead",
        directory: "tools/admin",
        sides: [],
        packs: ["axios"],
      },
      line: "tools/admin: a project the axios pack would read, because init doesn't look that deep. Run `suss init tools/admin`.",
      clause:
        "suss didn't read tools/admin, a project the axios pack would read, because init doesn't look that deep",
    },
    {
      part: {
        kind: "projectNotRead",
        directory: "tools/admin",
        sides: [],
        packs: ["react", "axios", "node"],
      },
      line: "tools/admin: a project the react, axios and node packs would read, because init doesn't look that deep. Run `suss init tools/admin`.",
      clause:
        "suss didn't read tools/admin, a project the react, axios and node packs would read, because init doesn't look that deep",
    },
  ],
  projectNoPackRead: [
    {
      part: { kind: "projectNoPackRead", ...api, language: "ruby" },
      line: "services/api: Ruby source, because suss didn't find a pack for it.",
      clause:
        "suss didn't read Ruby source in services/api, because suss didn't find a pack for it",
    },
    {
      part: { kind: "projectNoPackRead", ...api, language: "elixir" },
      line: "services/api: elixir source, because suss didn't find a pack for it.",
      clause:
        "suss didn't read elixir source in services/api, because suss didn't find a pack for it",
    },
    {
      part: { kind: "projectNoPackRead", ...api },
      line: "services/api: source, because suss didn't find a pack for it.",
      clause:
        "suss didn't read source in services/api, because suss didn't find a pack for it",
    },
  ],
  folderLeftOut: [
    {
      part: {
        kind: "folderLeftOut",
        ...api,
        packs: ["express", "pg"],
        reason: "tsconfig.json here doesn't include any source file",
      },
      line: "services/api: what the express and pg packs would read, because tsconfig.json here doesn't include any source file.",
      clause:
        "suss didn't read what the express and pg packs would read in services/api, because tsconfig.json here doesn't include any source file",
    },
    {
      part: {
        kind: "folderLeftOut",
        ...api,
        packs: [],
        reason: "there is no Python source here for an extract to read",
      },
      line: "services/api: what a pack would read, because there is no Python source here for an extract to read.",
      clause:
        "suss didn't read what a pack would read in services/api, because there is no Python source here for an extract to read",
    },
  ],
  formatNotRead: [
    {
      part: {
        kind: "formatNotRead",
        directory: "web/client",
        sides: [],
        format: ".vue",
        count: 12,
      },
      line: "web/client: 12 Vue single-file components, because suss doesn't read that format.",
      clause:
        "suss didn't read 12 Vue single-file components in web/client, because suss doesn't read that format",
    },
    {
      part: {
        kind: "formatNotRead",
        directory: "web/client",
        sides: [],
        format: ".svelte",
        count: 1,
      },
      line: "web/client: 1 Svelte component, because suss doesn't read that format.",
      clause:
        "suss didn't read 1 Svelte component in web/client, because suss doesn't read that format",
    },
    {
      part: {
        kind: "formatNotRead",
        directory: "web/client",
        sides: [],
        format: ".astro",
        count: 2,
      },
      line: "web/client: 2 .astro files, because suss doesn't read that format.",
      clause:
        "suss didn't read 2 .astro files in web/client, because suss doesn't read that format",
    },
  ],
  testFilesNotRead: [
    {
      part: {
        kind: "testFilesNotRead",
        directory: ".",
        language: "go",
        sides: [],
        count: 132,
      },
      line: "the project root: 132 test files, because suss doesn't read Go tests yet.",
      clause:
        "suss didn't read 132 test files in the project root, because suss doesn't read Go tests yet",
    },
    {
      part: { kind: "testFilesNotRead", ...api, count: 1 },
      line: "services/api: 1 test file, because suss doesn't read them yet.",
      clause:
        "suss didn't read 1 test file in services/api, because suss doesn't read them yet",
    },
  ],
  sourceNotRead: [
    {
      part: {
        kind: "sourceNotRead",
        ...api,
        files: ["store/orders.go"],
        reason: "EACCES: permission denied, open 'store/orders.go'",
      },
      line: "store/orders.go: all of it, because EACCES: permission denied, open 'store/orders.go'.",
      clause:
        "suss didn't read store/orders.go, because EACCES: permission denied, open 'store/orders.go'",
    },
  ],
  libraryWithoutPack: [
    {
      part: { kind: "libraryWithoutPack", ...api, library: "grape" },
      line: "services/api: the code that uses grape, because suss has no pack for grape.",
      clause:
        "suss didn't read the code in services/api that uses grape, because suss has no pack for grape",
    },
  ],
  manifestReadInPart: [
    {
      part: {
        kind: "manifestReadInPart",
        ...api,
        manifest: "services/api/requirements.txt",
        reason:
          "`-e ../shared` installs from a path rather than naming a library, so suss doesn't read anything from it.",
      },
      line: "services/api/requirements.txt: part of it, because `-e ../shared` installs from a path rather than naming a library, so suss doesn't read anything from it.",
      clause:
        "suss didn't read part of services/api/requirements.txt, because `-e ../shared` installs from a path rather than naming a library, so suss doesn't read anything from it",
    },
  ],
  contractUnread: [
    {
      part: {
        kind: "contractUnread",
        ...api,
        reader: "cloudformation",
        file: "services/api/template.yaml",
        reason: "the cloudformation reader didn't find anything it reads there",
      },
      line: "services/api/template.yaml: what it declares, because the cloudformation reader didn't find anything it reads there.",
      clause:
        "suss didn't read what services/api/template.yaml declares, because the cloudformation reader didn't find anything it reads there",
    },
  ],
  servedBeside: [
    {
      part: {
        kind: "servedBeside",
        ...api,
        pack: "fastapi",
        by: "middleware",
        file: "services/api/main.py",
        line: 248,
        written: "app.add_middleware(AuditMiddleware)",
      },
      line: "services/api/main.py:248: what `app.add_middleware(AuditMiddleware)` responds to, because the fastapi pack doesn't read what middleware does.",
      clause:
        "suss didn't read what `app.add_middleware(AuditMiddleware)` responds to at services/api/main.py:248, because the fastapi pack doesn't read what middleware does",
    },
    {
      part: {
        kind: "servedBeside",
        ...api,
        pack: "fastapi",
        by: "mount",
        file: "services/api/main.py",
        line: 269,
        written: 'app.mount("/", app=frontend)',
      },
      line: 'services/api/main.py:269: the routes `app.mount("/", app=frontend)` mounts, because the fastapi pack didn\'t follow it.',
      clause:
        "suss didn't read the routes `app.mount(\"/\", app=frontend)` mounts at services/api/main.py:269, because the fastapi pack didn't follow it",
    },
    {
      part: {
        kind: "servedBeside",
        ...api,
        pack: "fastify",
        by: "package",
        file: "services/api/app.ts",
        line: 12,
        written: "app.register(autoload)",
      },
      line: "services/api/app.ts:12: the routes `app.register(autoload)` adds, because the fastify pack doesn't read routes that come from a package.",
      clause:
        "suss didn't read the routes `app.register(autoload)` adds at services/api/app.ts:12, because the fastify pack doesn't read routes that come from a package",
    },
    {
      part: {
        kind: "servedBeside",
        directory: "web",
        sides: [],
        pack: "nextjs",
        by: "unread",
        file: "web/next.config.js",
        line: 3,
        written: "...shared",
      },
      line: "web/next.config.js:3: what `...shared` adds, because the nextjs pack doesn't read it, and it can add routes or middleware.",
      clause:
        "suss didn't read what `...shared` adds at web/next.config.js:3, because the nextjs pack doesn't read it, and it can add routes or middleware",
    },
    {
      part: {
        kind: "servedBeside",
        directory: "web",
        sides: [],
        pack: "nextjs",
        by: "wrapper",
        file: "web/next.config.js",
        line: 3,
        written: "withPlugin",
      },
      line: "web/next.config.js:3: what `withPlugin` adds to the config, because the nextjs pack couldn't work it out, and it can add routes.",
      clause:
        "suss didn't read what `withPlugin` adds to the config at web/next.config.js:3, because the nextjs pack couldn't work it out, and it can add routes",
    },
    {
      part: {
        kind: "servedBeside",
        ...api,
        pack: "express",
        by: "static",
        file: "src/app.ts",
        line: 9,
      },
      line: "src/app.ts:9: what the static folder serves, because the express pack couldn't work out its path.",
      clause:
        "suss didn't read what the static folder serves at src/app.ts:9, because the express pack couldn't work out its path",
    },
    {
      part: {
        kind: "servedBeside",
        ...api,
        pack: "express",
        by: "redirect",
        file: "src/app.ts",
        line: 9,
      },
      line: "src/app.ts:9: what the redirect serves, because the express pack couldn't work out its path.",
      clause:
        "suss didn't read what the redirect serves at src/app.ts:9, because the express pack couldn't work out its path",
    },
  ],
  routeUnread: [
    {
      part: {
        kind: "routeUnread",
        ...api,
        pack: "fastapi",
        unit: "list_orders",
        file: "services/api/orders.py",
        line: 10,
        method: "GET",
        path: null,
      },
      line: "services/api/orders.py:10: the path of the route list_orders, because the fastapi pack couldn't work it out.",
      clause:
        "suss didn't read the path of the route list_orders at services/api/orders.py:10, because the fastapi pack couldn't work it out",
    },
    {
      part: {
        kind: "routeUnread",
        ...api,
        pack: "fastapi",
        unit: "list_orders",
        file: "services/api/orders.py",
        line: 10,
        method: null,
        path: null,
      },
      line: "services/api/orders.py:10: the method and the path of the route list_orders, because the fastapi pack couldn't work them out.",
      clause:
        "suss didn't read the method and the path of the route list_orders at services/api/orders.py:10, because the fastapi pack couldn't work them out",
    },
    {
      part: {
        kind: "routeUnread",
        ...api,
        pack: "fastapi",
        unit: "list_orders",
        file: "services/api/orders.py",
        line: 10,
        method: null,
        path: "/orders",
      },
      line: "services/api/orders.py:10: the method of the route list_orders, because the fastapi pack couldn't work it out.",
      clause:
        "suss didn't read the method of the route list_orders at services/api/orders.py:10, because the fastapi pack couldn't work it out",
    },
  ],
  packStatesNothing: [
    {
      part: {
        kind: "packStatesNothing",
        workspace: "@acme/api",
        directory: ".",
        sides: [],
        pack: "hono",
      },
      line: "@acme/api: what serves requests beside the hono routes, because the hono pack doesn't look for it.",
      clause:
        "suss didn't read what serves requests beside the hono routes in @acme/api, because the hono pack doesn't look for it",
    },
    {
      part: {
        kind: "packStatesNothing",
        workspace: "",
        directory: ".",
        sides: [],
        pack: "flask-restx",
      },
      line: "the project root: what serves requests beside the flask-restx routes, because the flask-restx pack doesn't look for it.",
      clause:
        "suss didn't read what serves requests beside the flask-restx routes in the project root, because the flask-restx pack doesn't look for it",
    },
  ],
  entryNotRead: [
    {
      part: {
        kind: "entryNotRead",
        ...api,
        runtime: "orders-worker",
        file: "dist/worker.js",
      },
      line: "dist/worker.js: the entry file of orders-worker, because the reads in this run left it out.",
      clause:
        "suss didn't read dist/worker.js, the entry file of orders-worker, because the reads in this run left it out",
    },
  ],
};

describe("the words for a part", () => {
  it.each(
    Object.entries(WORDED).flatMap(([kind, all]) =>
      all.map((one, index) => ({
        case: `${kind} ${index + 1}`,
        part: one.part as UnreadPart,
        line: one.line,
        clause: one.clause,
      })),
    ),
  )("reads as a line and as a clause: $case", ({ part, line, clause }) => {
    expect(unreadLine(part)).toBe(line);
    expect(unreadClause(part)).toBe(clause);
  });

  it("has a row for every kind", () => {
    expect(Object.keys(UNREAD_WORDS).sort()).toEqual(
      Object.keys(WORDED).sort(),
    );
  });
});

describe("the JavaScript a tsconfig leaves out", () => {
  const leftOut = {
    tsconfig: "tsconfig.json",
    included: 5,
    count: 1,
    example: "a.js",
  };

  it.each([
    [{ count: 20 }, false],
    [{ count: 21 }, true],
    [{ entry: "app" as const }, true],
    [{ entry: "bin" as const }, false],
    [{ count: 2, entry: "bin" as const }, true],
    [{ entry: "bin" as const, included: 0 }, true],
    [{ included: 0 }, true],
    [{ serves: { pack: "express", file: "a.js" } }, true],
    [{ allowJs: false as const }, true],
    [{ excluded: 1 }, true],
  ])("with %o, a list for people has it: %s", (facts, shown) => {
    expect(
      isUnreadShown({
        kind: "javascriptLeftOut",
        ...api,
        ...leftOut,
        ...facts,
      }),
    ).toBe(shown);
  });

  it("says how many files the tsconfig includes, or that it doesn't include any", () => {
    expect(describeJavaScriptLeftOut(leftOut).problem).toBe(
      "tsconfig.json includes 5 files here and leaves out 1 JavaScript file, a.js.",
    );
    expect(
      describeJavaScriptLeftOut({ ...leftOut, included: 0, count: 2 }).problem,
    ).toBe(
      "tsconfig.json doesn't include any file here, and leaves out 2 JavaScript files, such as a.js.",
    );
  });

  it.each([
    [{ count: 20 }, false],
    [{ count: 21 }, true],
    [{ count: 1, serves: { pack: "express", file: "a.js" } }, true],
  ])("source outside every project, with %o, is in it: %s", (facts, shown) => {
    expect(
      isUnreadShown({
        kind: "sourceOutsideProjects",
        directory: ".",
        sides: [],
        projects: ["install"],
        example: "a.js",
        ...facts,
      }),
    ).toBe(shown);
  });

  it("says which files its exclude matches, when that isn't all of them", () => {
    const part = { ...leftOut, count: 7, excluded: 4 };

    expect(describeJavaScriptLeftOut(part).problem).toBe(
      "tsconfig.json includes 5 files here and leaves out 7 JavaScript files, such as a.js, because its `exclude` matches 4 of them.",
    );
    expect(
      unreadClause({ kind: "javascriptLeftOut", ...api, ...part }),
    ).toContain("because the `exclude` in tsconfig.json matches 4 of them");
  });

  it("says how to leave out what suss reads anyway", () => {
    expect(describeJavaScriptRead({ ...leftOut, count: 2551 })).toEqual([
      "suss reads 2,551 JavaScript files that tsconfig.json doesn't include, such as a.js. To leave them out, add their folder to the `exclude` in that tsconfig, or set its `allowJs` to false.",
    ]);
  });

  it.each([
    [
      1,
      "suss leaves out 1 more JavaScript file, lib/xss.js, because a build tool wrote it. To read it, pass it to `suss extract` with --files.",
    ],
    [
      3,
      "suss leaves out 3 more JavaScript files, such as lib/xss.js, because a build tool wrote them. To read them, pass them to `suss extract` with --files.",
    ],
  ])(
    "says in a second line that a build tool wrote %d of them",
    (count, line) => {
      const builtFiles = { count, example: "lib/xss.js" };

      expect(describeJavaScriptRead({ ...leftOut, builtFiles })[1]).toBe(line);
    },
  );

  it("knows each of its lines about the JavaScript suss reads", () => {
    const counts = [1, 2, 2_551].flatMap((count) =>
      [undefined, "app" as const, "bin" as const].map((entry) => ({
        count,
        example: "src/App.jsx",
        ...(entry === undefined ? {} : { entry }),
      })),
    );
    for (const read of counts) {
      for (const builtFiles of [undefined, ...counts]) {
        const lines = describeJavaScriptRead({
          ...leftOut,
          ...read,
          ...(builtFiles === undefined ? {} : { builtFiles }),
        });

        expect(lines).toHaveLength(builtFiles === undefined ? 1 : 2);
        expect(lines.filter((line) => !isJavaScriptReadLine(line))).toEqual([]);
      }
    }
    for (const line of [
      "Wrote 3 summaries to out.json in 1.20s",
      describeJavaScriptLeftOut({ ...leftOut, built: 1 }).problem,
    ]) {
      expect(isJavaScriptReadLine(line)).toBe(false);
    }
  });

  it.each([
    [{ count: 1, built: 1 }, "because a build tool wrote it."],
    [{ count: 4, built: 1 }, "because a build tool wrote 1 of them."],
    [
      { count: 4, built: 1, excluded: 3 },
      "because its `exclude` matches 3 of them and a build tool wrote 1 of them.",
    ],
  ])("says when %o has the app in it as a built file", (facts, because) => {
    const part = {
      ...leftOut,
      example: "server.min.js",
      entry: "app" as const,
      ...facts,
    };

    const { problem, fix } = describeJavaScriptLeftOut(part);
    expect(problem).toContain(
      `server.min.js, which package.json points to, ${because}`,
    );
    expect(fix).toContain("To read a built file, pass it to");
    expect(isUnreadShown({ kind: "javascriptLeftOut", ...api, ...part })).toBe(
      true,
    );
  });

  it("shows every other kind of part", () => {
    expect(
      isUnreadShown({ kind: "libraryWithoutPack", ...api, library: "grape" }),
    ).toBe(true);
  });
});

describe("the text of the run findings that come from parts", () => {
  const at = { directory: ".", sides: [] };

  it("keeps the words each finding had before the record", () => {
    expect(
      UNREAD_FINDING_WORDS.packNeedsConfig({
        kind: "packNeedsConfig",
        ...at,
        pack: "sqlalchemy",
        option: "storageSystem",
        example: '{"storageSystem":"postgresql"}',
      }),
    ).toEqual({
      description:
        'The sqlalchemy pack doesn\'t read anything until storageSystem is set, for example {"storageSystem":"postgresql"}, so its boundaries are missing from these summaries.',
      remedy:
        "Write that to a JSON file, pass it as -f sqlalchemy=<config.json> to the extract, and run the check again.",
    });
    expect(
      UNREAD_FINDING_WORDS.packPathMissing({
        kind: "packPathMissing",
        ...at,
        pack: "prisma",
        option: "schemaPath",
        value: "/nowhere/schema.prisma",
        configFile: "/repo/suss.prisma.json",
        resolved: "/nowhere/schema.prisma",
      }),
    ).toEqual({
      description:
        "The prisma pack's schemaPath is /nowhere/schema.prisma in /repo/suss.prisma.json, and there is nothing there. Whatever the pack would have read there is missing from these summaries.",
      remedy:
        "Set schemaPath to a path that exists. Then run the extract and the check again.",
    });
    expect(
      UNREAD_FINDING_WORDS.tsconfigPartlyRead({
        kind: "tsconfigPartlyRead",
        ...at,
        file: "/repo/tsconfig.json",
        message: "Unknown compiler option 'x'.",
      }),
    ).toEqual({
      description:
        "TypeScript could not read all of /repo/tsconfig.json: Unknown compiler option 'x'. suss read the project with TypeScript's defaults in place of what it could not read. Code can read differently under those defaults, so summaries can be missing.",
      remedy:
        "Fix the tsconfig so TypeScript reads it without an error. An option newer than the TypeScript suss reads with is suss's limitation, and worth reporting. Then run the extract and the check again.",
    });
  });

  it("gives a failed read's own remedy, and a general one to a read without its own", () => {
    const failed: UnreadPartOf<"readFailed"> = {
      kind: "readFailed",
      ...at,
      command: "suss extract --lang ruby",
      reason: "ran out of its 4096 MB heap",
    };
    expect(UNREAD_FINDING_WORDS.readFailed(failed)).toEqual({
      description:
        "`suss extract --lang ruby` ran out of its 4096 MB heap, so the summaries it would have written are missing from this check.",
      remedy:
        "Run that command by itself to see the whole error, and fix what it says. Then run the check again.",
    });
    expect(
      UNREAD_FINDING_WORDS.readFailed({
        ...failed,
        remedy: "Pass --read-memory with more megabytes.",
      }).remedy,
    ).toBe("Pass --read-memory with more megabytes. Then run the check again.");
  });
});
