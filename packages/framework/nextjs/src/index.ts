/**
 * Next.js takes a route from where its file is, with no registration
 * call. `app/api/orders/[id]/route.ts` serves `/api/orders/{id}`, and each
 * HTTP method it serves is a separate export, so discovery reads the
 * file's path and its export names. Page components are left to the
 * React pack. The README covers `pages/api` handlers and server actions.
 */

import fs from "node:fs";
import path from "node:path";

import { describeDiscovery } from "@suss/recognize";
import { nodeResponseTerminals, nodeStatusWrites } from "@suss/runtime-node";

import { CONFIG_WRAPPERS } from "./configWrappers.js";

import type {
  BindingExtraction,
  DeclaredDiscoveryPattern,
  DiscoveryPattern,
  LibraryVersions,
  PatternPack,
  ServedBesideDeclaration,
  TerminalPattern,
} from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";

/**
 * What the extraction cache keys this pack's results on. Bump it on any
 * change to the units it finds or what it reads into them.
 */
const VERSION = "7";

const ROUTE_METHODS = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
];

/**
 * In the app directory each nested directory is a path segment and a
 * directory in brackets is a parameter. A directory in parentheses groups
 * files without adding to the URL, and the file name `route` or `page`
 * adds no segment.
 */
const APP_ROUTES: Extract<BindingExtraction["path"], { type: "fromFilename" }> =
  {
    type: "fromFilename",
    root: "app",
    dropBasenames: ["route", "page"],
    dynamic: "brackets",
    dropParenthesized: true,
  };

/** In the pages directory the file itself is the route. */
const PAGES_ROUTES: Extract<
  BindingExtraction["path"],
  { type: "fromFilename" }
> = {
  type: "fromFilename",
  root: "pages",
  dropBasenames: ["index"],
  dynamic: "brackets",
};

/**
 * `Response` is a platform global that needs no import, so only the
 * `NextResponse` terminals check for this module.
 */
const NEXT_SERVER = ["next/server"];

/**
 * An app-router handler returns its response. It takes the route context
 * second, where a pages handler takes the response object, so it is read
 * with these alone and none of the pages patterns on that parameter.
 */
const APP_TERMINALS: TerminalPattern[] = [
  {
    // NextResponse.json(body, { status })
    kind: "response",
    match: {
      type: "functionCall",
      functionName: "NextResponse.json",
      requiresImport: NEXT_SERVER,
    },
    extraction: {
      body: { from: "argument", position: 0 },
      statusCode: { from: "argumentProperty", position: 1, name: "status" },
      defaultStatusCode: 200,
    },
  },
  {
    // Response.json(body, { status }), the platform's own, which a
    // handler can call without an import.
    kind: "response",
    match: { type: "functionCall", functionName: "Response.json" },
    extraction: {
      body: { from: "argument", position: 0 },
      statusCode: { from: "argumentProperty", position: 1, name: "status" },
      defaultStatusCode: 200,
    },
  },
  {
    // new Response(body, { status }), which a handler returns for a
    // body that is not JSON, such as a stream or plain text.
    kind: "response",
    match: { type: "functionCall", functionName: "Response" },
    extraction: {
      body: { from: "argument", position: 0 },
      statusCode: { from: "argumentProperty", position: 1, name: "status" },
      defaultStatusCode: 200,
    },
  },
  {
    // new NextResponse(body, { status }), the same constructor with
    // Next.js's cookie methods on what it builds.
    kind: "response",
    match: {
      type: "functionCall",
      functionName: "NextResponse",
      requiresImport: NEXT_SERVER,
    },
    extraction: {
      body: { from: "argument", position: 0 },
      statusCode: { from: "argumentProperty", position: 1, name: "status" },
      defaultStatusCode: 200,
    },
  },
  {
    // NextResponse.redirect(url) sends a 307 by default. Another status
    // goes in an init object, which this pack does not read yet.
    kind: "response",
    match: {
      type: "functionCall",
      functionName: "NextResponse.redirect",
      requiresImport: NEXT_SERVER,
    },
    extraction: { defaultStatusCode: 307 },
  },
  { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
];

/** From the version that brought a behavior to the last one it was checked on. */
function since(version: string): LibraryVersions {
  return { library: "next", versions: `>=${version} <17.0.0` };
}

interface NavigationStatus {
  status?: number;
  otherStatusDoubt?: string;
  versions?: LibraryVersions;
}

/** What a call to one of the functions in `next/navigation` that throw does to the path it's on. */
function navigationThrow(
  functionName: string,
  { status, otherStatusDoubt, versions }: NavigationStatus = {},
): TerminalPattern {
  return {
    kind: "throw",
    match: {
      type: "throwingCall",
      functionName,
      importedFrom: ["next/navigation"],
      errorClass: "Error",
      ...(otherStatusDoubt === undefined ? {} : { otherStatusDoubt }),
    },
    extraction: status === undefined ? {} : { defaultStatusCode: status },
    ...(versions === undefined ? {} : { versions }),
  };
}

/** Next.js 15.1 added both functions behind this setting, and without it they throw an ordinary error, a 500. */
const AUTH_INTERRUPTS_DOUBT =
  "Next.js sends this status only when `experimental.authInterrupts` is on in its config, which suss doesn't read, and a 500 otherwise";

/**
 * The functions of `next/navigation` that throw, with the status Next.js
 * sends for each when nothing catches it. A route handler's `redirect`
 * sent 302 before 13.4.3, and `permanentRedirect` sent 307 before
 * 13.5.4. Any function of the app can call them, so every unit is read
 * with them.
 */
const NAVIGATION_THROWS: TerminalPattern[] = [
  navigationThrow("redirect", { status: 307, versions: since("13.4.3") }),
  navigationThrow("permanentRedirect", {
    status: 308,
    versions: since("13.5.4"),
  }),
  navigationThrow("notFound", { status: 404, versions: since("13.2.0") }),
  navigationThrow("forbidden", {
    status: 403,
    otherStatusDoubt: AUTH_INTERRUPTS_DOUBT,
    versions: since("15.1.0"),
  }),
  navigationThrow("unauthorized", {
    status: 401,
    otherStatusDoubt: AUTH_INTERRUPTS_DOUBT,
    versions: since("15.1.0"),
  }),
].map((pattern) => ({ ...pattern, inEveryUnit: true }));

/** Next.js reads these throws under `app` alone. In a pages handler each is an ordinary error, a 500. */
const NAVIGATION_FAILURES: TerminalPattern[] = [
  "redirect",
  "permanentRedirect",
  "notFound",
  "forbidden",
  "unauthorized",
].map((functionName) => navigationThrow(functionName, { status: 500 }));

/**
 * A server action returns a value where a route handler sends a response,
 * so it keeps its own terminals. An action that runs off its end returns
 * nothing to the client, which is a normal outcome for a form action. A
 * redirect in one has no status here, because the request decides it:
 * version 16 sends 303 for a form posted without JavaScript and 200 for
 * a call from the browser.
 */
const ACTION_TERMINALS: TerminalPattern[] = [
  navigationThrow("redirect"),
  navigationThrow("permanentRedirect"),
  { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
  { kind: "return", match: { type: "functionFallthrough" }, extraction: {} },
];

const SOURCE_EXTENSIONS = "{ts,tsx,js,jsx,mts,mjs,md,mdx}";

/** Where Next.js looks for its config, at the app's root. */
const CONFIG_FILES = [
  "next.config.js",
  "next.config.mjs",
  "next.config.cjs",
  "next.config.ts",
  "next.config.mts",
];

/**
 * What Next.js calls the file, and the function in it, that it runs in
 * front of every route. Version 16 renamed `middleware` to `proxy` and
 * still runs either. Middleware may send a response of its own from
 * 13.1, and before that it could only redirect or rewrite.
 */
const MIDDLEWARE_VERSIONS = {
  proxy: since("16.0.0"),
  middleware: since("13.1.0"),
};

const MIDDLEWARE_NAMES = Object.keys(MIDDLEWARE_VERSIONS);

/** The extensions Next.js looks for unless the config sets `pageExtensions`. */
const PAGE_EXTENSIONS = ["tsx", "ts", "jsx", "js"];

function middlewareFiles(name: string): string[] {
  return PAGE_EXTENSIONS.map((extension) => `${name}.${extension}`);
}

/** Where the file is: beside `app` and `pages`, which are at the project's root or under `src`. */
const MIDDLEWARE_FILES = MIDDLEWARE_NAMES.flatMap(middlewareFiles).flatMap(
  (file) => [file, `src/${file}`],
);

const MIDDLEWARE_MATCHER = { export: "config", property: "matcher" };

/** What sends a request to another path, which may not be one of the app's own. */
const REWRITE_CALLS = ["NextResponse.rewrite"];

/**
 * What the function in front of the routes does with a request. It sends
 * a response, or hands the request on: with `next()` to the route, with
 * `rewrite()` to another path, and by returning nothing. A redirect is
 * one it returns, since Next.js doesn't read what the functions of
 * `next/navigation` throw there.
 */
const MIDDLEWARE_TERMINALS: TerminalPattern[] = [
  ...["NextResponse.next", ...REWRITE_CALLS].map(
    (functionName): TerminalPattern => ({
      kind: "delegate",
      match: {
        type: "functionCall",
        functionName,
        requiresImport: NEXT_SERVER,
      },
      extraction: {},
    }),
  ),
  ...NAVIGATION_FAILURES,
  ...APP_TERMINALS,
  { kind: "delegate", match: { type: "functionFallthrough" }, extraction: {} },
];

const MIDDLEWARE: DiscoveryPattern[] = Object.entries(MIDDLEWARE_VERSIONS).map(
  ([name, versions]) => ({
    kind: "middleware",
    match: {
      type: "fileConvention",
      filePattern: `**/${name}.{${PAGE_EXTENSIONS.join(",")}}`,
      exportNames: [name, "default"],
      unit: { terminals: MIDDLEWARE_TERMINALS },
      runsInFrontOf: {
        files: middlewareFiles(name),
        directories: [APP_ROUTES.root, PAGES_ROUTES.root],
        matcher: MIDDLEWARE_MATCHER,
        requestPath: ["nextUrl.pathname", "nextUrl.href", "url"],
        versions,
      },
    },
  }),
);

/** Files under `app` that Next.js serves at their own path with an extension after it, such as `/sitemap.xml`. */
const METADATA_FILES = [
  "sitemap",
  "robots",
  "manifest",
  "icon",
  "apple-icon",
  "opengraph-image",
  "twitter-image",
  "favicon",
];

/**
 * What a Next.js app serves besides its API routes. suss doesn't read a
 * config key that moves every route, so an app that sets one isn't
 * checked for calls to missing routes.
 */
const SERVED_BESIDE: ServedBesideDeclaration = {
  pages: [
    { filePattern: `**/app/**/page.${SOURCE_EXTENSIONS}`, path: APP_ROUTES },
    {
      filePattern: `**/app/**/{${METADATA_FILES.join(",")}}.*`,
      path: APP_ROUTES,
      suffixed: true,
    },
    { filePattern: `**/pages/**/*.${SOURCE_EXTENSIONS}`, path: PAGES_ROUTES },
  ],
  staticDirectories: ["public"],
  config: {
    files: CONFIG_FILES,
    rules: [
      { key: "rewrites", by: "rewrite" },
      { key: "redirects", by: "redirect" },
    ],
    unread: ["basePath", "i18n", "pageExtensions", "exportPathMap"],
    wrappers: CONFIG_WRAPPERS,
  },
  middleware: {
    files: MIDDLEWARE_FILES,
    ...MIDDLEWARE_MATCHER,
    rewriteCalls: REWRITE_CALLS,
  },
  patternSyntax: "pathToRegexp",
  // A route file that exports GET serves HEAD with it, and one that
  // doesn't export OPTIONS gets a 204 listing the methods it does.
  otherMethods: {
    headOnGet: { library: "next", versions: ">=13.2.0 <17.0.0" },
    optionsOnRoutes: { library: "next", versions: ">=13.2.0 <17.0.0" },
  },
};

/** The config file beside each file the run reads, which decides what the app serves besides its routes. */
function configFilesFor(files: readonly string[]): string[] {
  const found = new Set<string>();
  const looked = new Set<string>();
  for (const file of files) {
    let directory = path.dirname(path.resolve(file));
    while (!looked.has(directory)) {
      looked.add(directory);
      for (const name of CONFIG_FILES) {
        const candidate = path.join(directory, name);
        if (fs.existsSync(candidate)) {
          found.add(candidate);
        }
      }
      directory = path.dirname(directory);
    }
  }
  return [...found].sort();
}

/** `res.status(404).json(body)` in a pages handler: the status it passes. */
function pagesSendAfterStatus(method: string): TerminalPattern {
  return {
    kind: "response",
    match: {
      type: "parameterMethodCall",
      parameterPosition: 1,
      methodChain: ["status", method],
    },
    extraction: {
      statusCode: { from: "argument", position: 0 },
      body: { from: "argument", position: 0 },
    },
  };
}

/** `res.json(body)` in a pages handler: the status set before it, or 200. */
function pagesSend(method: string): TerminalPattern {
  return {
    kind: "response",
    match: {
      type: "parameterMethodCall",
      parameterPosition: 1,
      methodChain: [method],
    },
    extraction: {
      body: { from: "argument", position: 0 },
      defaultStatusCode: 200,
      sendsWrittenStatus: true,
    },
  };
}

/** The functions a `"use server"` directive turns into server actions, each bound by its module and name. */
const SERVER_ACTIONS: DeclaredDiscoveryPattern = {
  kind: "action",
  match: {
    type: "marked",
    word: "use server",
    scopes: ["module", "function"],
    name: ["assignedName", "countInFile"],
    countedAs: "serverAction",
    unit: {
      terminals: ACTION_TERMINALS,
      inputMapping: { type: "allPositional" },
    },
  },
};

export function nextjsFramework(): PatternPack {
  return {
    name: "nextjs",
    version: VERSION,
    protocol: "http",
    languages: ["typescript", "javascript"],
    servedBeside: SERVED_BESIDE,
    transparentWrappers: [...CONFIG_WRAPPERS],
    discoveryInputs: configFilesFor,

    discovery: [
      {
        kind: "handler",
        match: {
          type: "fileConvention",
          filePattern: "**/app/**/route.{ts,tsx,js,jsx,mts,mjs}",
          exportNames: ROUTE_METHODS,
          unit: { terminals: APP_TERMINALS },
        },
        bindingExtraction: {
          method: { type: "fromExportName" },
          path: APP_ROUTES,
        },
      },
      {
        kind: "handler",
        match: {
          type: "fileConvention",
          filePattern: "**/pages/api/**/*.{ts,tsx,js,jsx,mts,mjs}",
          exportNames: ["default"],
        },
        bindingExtraction: {
          // One default export serves every method, so pairing matches it
          // against whichever method a caller uses.
          method: { type: "literal", value: "*" },
          path: PAGES_ROUTES,
        },
      },
      ...MIDDLEWARE,
      SERVER_ACTIONS,
    ],

    // Past the calls every unit is read with, only a pages handler is read
    // with these. One in the edge runtime returns a Response the way an app
    // handler does, so it gets the app terminals too.
    terminals: [
      ...NAVIGATION_THROWS,
      ...NAVIGATION_FAILURES,
      ...APP_TERMINALS,
      // A pages handler writes to the response object passed to it, as
      // an Express handler does.
      pagesSendAfterStatus("json"),
      pagesSend("json"),
      pagesSendAfterStatus("send"),
      pagesSend("send"),
      pagesSendAfterStatus("end"),
      // A pages handler's response is Node's, so `res.end()` and a stream
      // piped into it send it.
      ...nodeResponseTerminals({ parameterPosition: 1 }),
    ],

    // A pages handler can set the status on a line of its own and send
    // the response after it.
    statusWrites: [
      {
        type: "parameterMethodCall",
        parameterPosition: 1,
        method: "status",
        statusArgument: 0,
      },
      ...nodeStatusWrites({ parameterPosition: 1 }),
    ],

    // Both kinds of handler take the request first. An app handler gets a
    // context object with the route parameters second, and a pages handler
    // gets the response object in that position.
    inputMapping: {
      type: "positionalParams",
      params: [
        { position: 0, role: "request" },
        { position: 1, role: "context" },
      ],
    },
    requestMethod: [["request", "method"]],

    declarations: { declarations: [describeDiscovery(SERVER_ACTIONS)] },
  };
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-nextjs",
  dependencies: [{ ecosystem: "npm", name: "next" }],
  // A page imports `next/link` and serves nothing, and a handler needs no
  // import. `res.json()` isn't listed, since a page calls it on a fetch.
  servesWhen:
    /\bexport\s+(?:async\s+)?(?:function|const)\s+(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b|\bres\.status\s*\(|\breq\.(?:method|query|body)\b/,
  reads: `Next.js route handlers, pages and server actions. The route comes from where the file is on disk, and a \`"use server"\` function becomes an action unit.`,
};

export default nextjsFramework;
