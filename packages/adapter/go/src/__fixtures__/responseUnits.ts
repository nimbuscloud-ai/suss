/** Reads one handler's responses under the patterns a net/http or a router pack would declare, and prints each branch as a line. */

import { goResponseBranches } from "../responses.js";
import { packProject } from "./packProject.js";

import type {
  RawBranch,
  RawParameter,
  StatusFrom,
  TerminalPattern,
} from "@suss/extractor";
import type { GoResponsePatterns } from "../terminals.js";
import type { PackProject } from "./packProject.js";

export const WRITER: RawParameter[] = [
  { name: "w", position: 0, role: "response", typeText: null },
  { name: "r", position: 1, role: "request", typeText: null },
];

export const CONTEXT: RawParameter[] = [
  { name: "c", position: 0, role: "context", typeText: null },
];

function netHttpCall(
  functionName: string,
  extraction: TerminalPattern["extraction"],
): TerminalPattern {
  return {
    kind: "response",
    match: { type: "functionCall", functionName, requiresImport: ["net/http"] },
    extraction,
  };
}

/** net/http sends the status of the first `WriteHeader` on the path, and 200 where there was none. */
const FIRST_WRITE_HEADER: StatusFrom = {
  earlier: { method: "WriteHeader", at: 0, on: "response", keeps: "first" },
  otherwise: 200,
};

/** How net/http sends, as a pack would declare it. */
export const NET_HTTP: GoResponsePatterns = {
  flushes: [{ on: "response", method: "Flush", otherwise: 200 }],
  terminals: [
    netHttpCall("Error", {
      statusCode: { from: "argument", position: 2 },
      body: { from: "argument", position: 1 },
    }),
    netHttpCall("NotFound", { defaultStatusCode: 404 }),
    netHttpCall("Redirect", { statusCode: { from: "argument", position: 3 } }),
    {
      kind: "response",
      match: {
        type: "parameterArgumentCall",
        parameterRole: "response",
        callee: {
          functionName: "NewEncoder",
          requiresImport: ["encoding/json"],
        },
      },
      extraction: {},
      statusFrom: FIRST_WRITE_HEADER,
    },
    {
      kind: "response",
      match: {
        type: "parameterMethodCall",
        parameterRole: "response",
        methodChain: ["Write"],
      },
      extraction: {},
      statusFrom: FIRST_WRITE_HEADER,
    },
  ],
};

/** A framework's error, which it responds with when the handler returns it. */
export const MAKES_ERROR: TerminalPattern = {
  kind: "response",
  match: {
    type: "functionCall",
    functionName: "NewHTTPError",
    requiresImport: ["example.com/web"],
  },
  extraction: { statusCode: { from: "argument", position: 0 } },
};

/** A made-up router whose handler takes a context it responds through. */
export const ROUTER: GoResponsePatterns = {
  terminals: [
    {
      kind: "response",
      match: {
        type: "parameterMethodCall",
        parameterRole: "context",
        methodChain: ["JSON"],
      },
      extraction: {
        statusCode: { from: "argument", position: 0 },
        body: { from: "argument", position: 1 },
      },
    },
  ],
};

export async function branchesOf(
  project: PackProject,
  file: string,
  declaration: string,
  patterns: GoResponsePatterns,
  parameters: readonly RawParameter[],
): Promise<RawBranch[]> {
  const fn = project.node(
    file,
    declaration,
    declaration.startsWith("func (")
      ? "method_declaration"
      : "function_declaration",
  );
  const read = goResponseBranches(fn, {
    run: project,
    file: project.path(file),
    patterns,
    parameters,
  });
  if (read === null) {
    throw new Error(`${file} was not read`);
  }
  return read.branches;
}

/** What each handler in a file sends, by its name. A handler is a function or a method, and takes `w` and `r`, or a context `c` alone. */
export async function sentByHandlers(
  files: Readonly<Record<string, string>>,
  file: string,
  patterns: GoResponsePatterns = NET_HTTP,
  parameters: readonly RawParameter[] = WRITER,
): Promise<Record<string, string[]>> {
  const project = await packProject(files);
  const handlers = [
    ...(files[file] ?? "").matchAll(
      /^(func (?:\([^)]*\) )?(\w+)\()(?:c \S+\)|w \S+, r )/gm,
    ),
  ];
  const all: [string, string[]][] = [];
  for (const [, declaration = "", name = ""] of handlers) {
    const branches = await branchesOf(
      project,
      file,
      declaration,
      patterns,
      parameters,
    );
    all.push([name, sent(branches)]);
  }
  return Object.fromEntries(all);
}

/** Each branch as its status, its conditions, and whether suss read what sent it. */
export function sent(branches: readonly RawBranch[]): string[] {
  return branches.map((branch) => {
    const { statusCode, unreadSend, statusDoubt } = branch.terminal;
    const status =
      statusCode === null
        ? "none"
        : statusCode.type === "literal"
          ? String(statusCode.value)
          : `unread ${statusCode.sourceText}`;
    const when = branch.conditions
      .map((one) =>
        one.polarity === "positive" ? one.sourceText : `not ${one.sourceText}`,
      )
      .join(", ");
    const kind =
      branch.terminal.kind === "response" ? "" : `${branch.terminal.kind} `;
    const doubt = statusDoubt === undefined ? "" : " (in doubt)";
    return `${kind}${status}${unreadSend === true ? " (unread)" : ""}${doubt} when ${when || "always"}`;
  });
}
