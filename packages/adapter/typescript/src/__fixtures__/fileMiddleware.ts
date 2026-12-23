/**
 * A pack for a framework that takes its routes from where files are and
 * runs the function in one more file in front of them, for tests of what
 * that function adds to each route.
 */

import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";
import type {
  BindingExtraction,
  DiscoveryPattern,
  PatternPack,
  TerminalPattern,
} from "@suss/extractor";

const RESPONSES: TerminalPattern[] = [
  {
    kind: "response",
    match: { type: "functionCall", functionName: "Response.json" },
    extraction: {
      body: { from: "argument", position: 0 },
      statusCode: { from: "argumentProperty", position: 1, name: "status" },
      defaultStatusCode: 200,
    },
  },
];

const IN_FRONT: TerminalPattern[] = [
  ...RESPONSES,
  {
    kind: "delegate",
    match: { type: "functionCall", functionName: "goOn" },
    extraction: {},
  },
  { kind: "delegate", match: { type: "functionFallthrough" }, extraction: {} },
];

function routesUnder(
  root: string,
  dropBasenames: string[],
): BindingExtraction["path"] {
  return { type: "fromFilename", root, dropBasenames, dynamic: "brackets" };
}

const NAMES = ["proxy", "middleware"];

const FRONT: DiscoveryPattern[] = NAMES.map((name) => ({
  kind: "middleware",
  match: {
    type: "fileConvention",
    filePattern: `**/${name}.ts`,
    exportNames: [name, "default"],
    unit: { terminals: IN_FRONT },
    runsInFrontOf: {
      files: [`${name}.ts`],
      directories: ["app", "pages"],
      matcher: { export: "config", property: "matcher" },
      requestPath: ["nextUrl.pathname", "url"],
      versions: { library: "shop-routes", versions: ">=1.0.0 <2.0.0" },
    },
  },
}));

export const fileRoutes: PatternPack = {
  name: "shop-routes",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "handler",
      match: {
        type: "fileConvention",
        filePattern: "**/app/**/route.ts",
        exportNames: ["GET", "POST"],
      },
      bindingExtraction: {
        method: { type: "fromExportName" },
        path: routesUnder("app", ["route"]),
      },
    },
    {
      kind: "handler",
      match: {
        type: "fileConvention",
        filePattern: "**/pages/api/**/*.ts",
        exportNames: ["default"],
      },
      bindingExtraction: {
        method: { type: "literal", value: "*" },
        path: routesUnder("pages", ["index"]),
      },
    },
    ...FRONT,
  ],
  terminals: RESPONSES,
  inputMapping: { type: "positionalParams", params: [] },
};

/** Each status a unit sends, and the reason beside one in doubt. */
function statusesOf(unit: BehavioralSummary): string[] {
  return unit.transitions.map(statusOf);
}

function statusOf({ output, confidence }: Transition): string {
  const sent =
    output.type === "response" && output.statusCode?.type === "literal"
      ? String(output.statusCode.value)
      : output.type;
  return confidence?.level === "low" ? `${sent}: ${confidence.reason}` : sent;
}

/** What each route sends, by its path. */
export function statusesByRoute(
  summaries: readonly BehavioralSummary[],
): Record<string, string[]> {
  return Object.fromEntries(
    summaries.flatMap((one) => {
      const semantics = one.identity.boundaryBinding?.semantics;
      return semantics !== undefined && "path" in semantics
        ? [[semantics.path, statusesOf(one)]]
        : [];
    }),
  );
}
