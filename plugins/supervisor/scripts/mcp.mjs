/**
 * Starts the suss MCP server over stdio for Claude Code, found the same
 * way the hooks find suss: the project's `@suss/mcp` when somebody
 * installed it and it is recent enough, then the plugin's own. The
 * server reads the directory Claude Code starts it in, which is the
 * project.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

import { crashOfferFor } from "./feedback.mjs";
import { findExecutable, startExecutable } from "./suss.mjs";

const pluginRoot =
  process.env.CLAUDE_PLUGIN_ROOT ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const projectDir = process.cwd();

const server = findExecutable({
  pkg: "@suss/mcp",
  bin: "suss-mcp",
  projectDir,
  pluginRoot,
});
if (server.leftOut !== undefined) {
  process.stderr.write(`[suss] ${server.leftOut}\n`);
}
const child = startExecutable(server, [projectDir], {
  cwd: projectDir,
  stdio: "inherit",
});

for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM"])) {
  process.on(signal, () => {
    child.kill(signal);
  });
}
child.on("exit", (code) => {
  process.exit(code ?? 1);
});
// A server that stops after it starts prints its own crash link. One
// that never started cannot, so the launcher asks the CLI for it.
child.on("error", async (error) => {
  const offer = await crashOfferFor(projectDir, pluginRoot);
  process.stderr.write(
    `[suss] could not start the MCP server: ${error.message}${offer}\n`,
  );
  process.exit(1);
});
