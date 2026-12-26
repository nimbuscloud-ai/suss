/**
 * The MCP server over suss.
 *
 * A model working in a repository can ask what a route serves, what
 * reads a table, and where the two sides of a boundary disagree, at the
 * point in a task where the question comes up. A document is read once
 * at the start of a session and then forgotten, and a tool is there
 * each time the model has to decide.
 *
 * The server keeps the summaries current while it runs, so an answer
 * describes the working tree as it is now.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { FEEDBACK_KINDS } from "@suss/cli";

import { FEEDBACK_DESCRIPTION, feedbackTool } from "./feedbackTool.js";
import { LiveSocket } from "./liveSocket.js";
import { Project } from "./project.js";
import {
  ASK_DESCRIPTION,
  askTool,
  attempt,
  CHECK_DESCRIPTION,
  checkTool,
  INSPECT_DESCRIPTION,
  INTENT_OUTCOMES_DESCRIPTION,
  inspectTool,
  intentOutcomesTool,
  STATUS_DESCRIPTION,
  STUB_DRAFT_DESCRIPTION,
  statusTool,
  stubDraftTool,
} from "./tools.js";
import { versionFrom } from "./version.js";

import type { ProjectOptions } from "./project.js";

export { LIVE_RECORD, LiveSocket, socketPathFor } from "./liveSocket.js";
export { Project } from "./project.js";

export type { LiveRequest, SussReply } from "./liveSocket.js";
export type { BuildReport, ProjectOptions } from "./project.js";

/**
 * A server with the tools registered, not yet connected.
 *
 * The caller connects it to a transport, so the same server runs over
 * stdio from the binary or over whatever transport a host uses. The
 * project starts building in the background, so the caller can connect
 * before the first extract finishes. A tool call that arrives before
 * then waits on project.settled().
 */
export function createServer(options: ServerOptions): {
  server: McpServer;
  project: Project;
  /** The plugin's socket, when `live` asked for one. */
  live: Promise<LiveSocket> | null;
} {
  const project = new Project(options);
  const live = options.live === true ? LiveSocket.open(project) : null;
  if (live !== null) {
    project.delayBuildsUntil(live);
  }
  void project.start();

  const server = new McpServer({
    name: "suss",
    version: VERSION,
  });

  server.registerTool(
    "suss_ask",
    {
      title: "Ask about a boundary",
      description: ASK_DESCRIPTION,
      annotations: READ_ONLY,
      inputSchema: {
        question: z
          .string()
          .describe("One of the eleven questions, in the words listed above."),
        limit: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "How many results to show before the rest are counted and left out. Defaults to 20; pass a larger number to see more of a long list, such as every caller of a widely-used function.",
          ),
      },
    },
    (args) => attempt("suss_ask", () => askTool(project, args)),
  );

  server.registerTool(
    "suss_check",
    {
      title: "Check both sides of every boundary",
      description: CHECK_DESCRIPTION,
      annotations: READ_ONLY,
      inputSchema: {
        boundary: z
          .string()
          .optional()
          .describe(
            'One boundary, file, or file:line to narrow to, such as "GET /users/:id" or "src/orders.ts". Leave it out for the whole project.',
          ),
        base: z
          .string()
          .optional()
          .describe(
            'A git ref the change branched from, such as "origin/main". The result keeps the findings this change introduced and lists the ones it resolved. Does not run with boundary.',
          ),
        confidence: z
          .enum(["high", "low"])
          .optional()
          .describe(
            '"high" leaves out the findings suss marked low confidence, each of which says why. "low", the default, keeps every finding.',
          ),
      },
    },
    (args) =>
      attempt("suss_check", () =>
        checkTool(project, {
          ...(args.boundary === undefined ? {} : { boundary: args.boundary }),
          ...(args.base === undefined ? {} : { base: args.base }),
          ...(args.confidence === undefined
            ? {}
            : { confidence: args.confidence }),
        }),
      ),
  );

  server.registerTool(
    "suss_boundaries",
    {
      title: "List the boundaries and how they pair",
      description: INSPECT_DESCRIPTION,
      annotations: READ_ONLY,
      inputSchema: {},
    },
    () => attempt("suss_boundaries", () => inspectTool(project)),
  );

  server.registerTool(
    "suss_stub_draft",
    {
      title: "Draft a dependency stub from observed use",
      description: STUB_DRAFT_DESCRIPTION,
      annotations: READ_ONLY,
      inputSchema: {
        package: z
          .string()
          .describe('The package to draft for, as imported: "@acme/kit".'),
      },
    },
    (args) => attempt("suss_stub_draft", () => stubDraftTool(project, args)),
  );

  server.registerTool(
    "suss_intent_outcomes",
    {
      title: "List the outcome ids a PRD scenario can link to",
      description: INTENT_OUTCOMES_DESCRIPTION,
      annotations: READ_ONLY,
      inputSchema: {
        intentDir: z
          .string()
          .optional()
          .describe(
            'The folder of intent documents, relative to the project root. Defaults to "intent", which is where suss check --intent reads.',
          ),
        boundary: z
          .string()
          .optional()
          .describe(
            'Keep only the documents whose boundary contains this text, such as "orders" or "@suss/checker". Leave it out for the whole folder.',
          ),
      },
    },
    (args) =>
      attempt("suss_intent_outcomes", () => intentOutcomesTool(project, args)),
  );

  server.registerTool(
    "suss_status",
    {
      title: "What this server is answering from",
      description: STATUS_DESCRIPTION,
      annotations: READ_ONLY,
      inputSchema: {},
    },
    () => attempt("suss_status", () => statusTool(project)),
  );

  server.registerTool(
    "suss_feedback",
    {
      title: "Draft a report about suss for the user",
      description: FEEDBACK_DESCRIPTION,
      annotations: READ_ONLY,
      inputSchema: {
        kind: z
          .enum(FEEDBACK_KINDS)
          .describe("Which of the five kinds, as listed above."),
        finding: z
          .record(z.string(), z.unknown())
          .optional()
          .describe(
            "For a wrong finding, the finding as suss_check returned it.",
          ),
        library: z
          .string()
          .optional()
          .describe(
            'The library, framework or file format the report is about, as the project depends on it: "flask", "@angular/common".',
          ),
        language: z
          .string()
          .optional()
          .describe('"typescript", "python", "ruby", "go" or "rust".'),
        what: z
          .string()
          .optional()
          .describe(
            "What went wrong, in the user's words or yours. It goes in the draft and never in the link.",
          ),
        error: z
          .string()
          .optional()
          .describe(
            "For a crash, the error text the suss tool returned. It goes in the draft and never in the link.",
          ),
      },
    },
    (args) => attempt("suss_feedback", () => feedbackTool(args)),
  );

  return { server, project, live };
}

export interface ServerOptions extends ProjectOptions {
  /**
   * Listen on the local socket the supervisor plugin's hooks use, or
   * build through the server already listening there. The executable
   * turns this on; a host embedding the server leaves it off.
   */
  live?: boolean;
}

/**
 * Every tool here reads.
 *
 * A host decides whether to ask a person before running something, and
 * these say it never has to: nothing changes a file, asking twice gives
 * the same answer, and the server talks to this machine alone.
 */
const READ_ONLY = {
  readOnlyHint: true,
  idempotentHint: true,
  destructiveHint: false,
  openWorldHint: false,
} as const;

/** The version this package was published at, read from its manifest. */
const VERSION = versionFrom(new URL("../package.json", import.meta.url));
