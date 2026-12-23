/**
 * Runs the server over stdio.
 *
 * A host starts this as a subprocess and talks MCP over the pipe, so
 * nothing but the protocol may go to stdout. Messages for a person go to
 * stderr.
 */

import { startWithEnoughHeap } from "@suss/cli/heap";

import type { LiveSocket } from "./liveSocket.js";
import type { BuildReport, Project } from "./project.js";

async function main(): Promise<void> {
  // Loaded only after the heap is settled, so a process that starts
  // itself again has not paid for loading the compiler twice.
  const [
    { StdioServerTransport },
    { setCacheDir, takeCacheDirFlag, whereReadsCameFrom },
    { createServer },
  ] = await Promise.all([
    import("@modelcontextprotocol/sdk/server/stdio.js"),
    import("@suss/cli"),
    import("./index.js"),
  ]);

  // Set before the server is made, because the cache and the live record
  // both read it when they are first written.
  const given = takeCacheDirFlag(process.argv.slice(2));
  if (given.cacheDir !== undefined) {
    setCacheDir(given.cacheDir);
  }
  const root = given.args[0] ?? process.cwd();
  const { server, project, live } = createServer({ root, live: true });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  stopWhenTheHostLeaves(live, project);

  // Written once the first build finishes rather than at startup, so
  // the handshake above never waits on a cold extract.
  await project.settled();
  const report = project.lastBuild();
  for (const line of startupNotes(root, report, whereReadsCameFrom)) {
    process.stderr.write(`[suss] ${line}\n`);
  }
  await live;
}

/**
 * Gives up the socket and exits when the host closes stdin or sends a
 * signal. A host can drop the pipe without a signal, and the file
 * watcher would otherwise keep the process running with the program.
 */
function stopWhenTheHostLeaves(
  live: Promise<LiveSocket> | null,
  project: Project,
): void {
  let stopping = false;
  const stop = (): void => {
    if (stopping) {
      return;
    }
    stopping = true;
    void Promise.resolve(live)
      .then(
        (socket) => socket?.close(),
        () => undefined,
      )
      .finally(() => {
        project.close({ exiting: true });
        process.exit(0);
      });
  };
  process.stdin.once("end", stop);
  process.stdin.once("close", stop);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

/** What a person should know about where the answers come from. */
function startupNotes(
  root: string,
  report: BuildReport,
  whereReadsCameFrom: (root: string, declared: boolean) => string,
): string[] {
  if (report.configured) {
    return report.failed;
  }
  if (report.ran.length + report.failed.length === 0) {
    return [
      `suss didn't find anything in ${root} that matches a pack. Every answer will be empty. Run \`suss init\` there to see what suss looked for.`,
    ];
  }
  return [whereReadsCameFrom(root, false), ...report.failed];
}

function serve(): Promise<void> {
  return main().catch(async (error: unknown) => {
    process.stderr.write(
      `[suss] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.stderr.write(await crashOffer(error));
    process.exit(1);
  });
}

/**
 * A server that has stopped cannot take a suss_feedback call, so it
 * prints the crash report link itself. A failure here must not hide the
 * error above it.
 */
async function crashOffer(error: unknown): Promise<string> {
  try {
    const { feedbackFor } = await import("@suss/cli");
    return `[suss] ${feedbackFor("crash", { error }).offer}\n`;
  } catch {
    return "";
  }
}

const USAGE = `Usage: suss-mcp [project-dir] [--cache-dir <path>]

Runs the suss MCP server over stdio for the project in project-dir
(default: the current directory). An MCP host starts this; you do not
talk to it directly.

  --cache-dir <path>  Write the cache under <path> instead of the
                      project's .suss directory. SUSS_CACHE_DIR does
                      the same.
  -h, --help          Print this and exit.
`;

/** A flag this server does not take, which would otherwise be read as the project. */
function unknownFlag(args: readonly string[]): string | undefined {
  return args.find(
    (arg) =>
      arg.startsWith("-") &&
      arg !== "--cache-dir" &&
      !arg.startsWith("--cache-dir="),
  );
}

const given = process.argv.slice(2);
if (given.includes("--help") || given.includes("-h")) {
  process.stdout.write(USAGE);
} else if (unknownFlag(given) !== undefined) {
  process.stderr.write(
    `suss-mcp does not take ${unknownFlag(given)}.\n\n${USAGE}`,
  );
  process.exitCode = 1;
} else {
  startWithEnoughHeap(serve);
}
