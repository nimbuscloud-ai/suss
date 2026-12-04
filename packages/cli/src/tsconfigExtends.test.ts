// An uninstalled monorepo package extends a shared config by its package
// name. The extract reads the config's options, and an extends that
// resolves to nothing shows in the health block, the note and the check.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { partsBeside } from "./__fixtures__/unreadNote.js";
import { checkDir } from "./check.js";
import { extract, incompletenessPathFor } from "./extract.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

let repo: string;
let previousExitCode: typeof process.exitCode;

beforeEach(() => {
  repo = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-tsconfig-extends-")),
  );
  previousExitCode = process.exitCode;
  process.exitCode = undefined;
});

afterEach(() => {
  process.exitCode = previousExitCode;
  fs.rmSync(repo, { recursive: true, force: true });
});

function write(relative: string, value: unknown): string {
  const file = path.join(repo, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    typeof value === "string" ? value : JSON.stringify(value, null, 2),
  );
  return file;
}

/** `Object.assign` is in the ES2015 library, so under TypeScript's ES5 default it has no type. */
const PANEL = `import type { ReactNode } from "react";

function PanelRoot({ children }: { children?: ReactNode }) {
  return <section className="panel">{children}</section>;
}

function Heading({ text }: { text: string }) {
  return <h2>{text}</h2>;
}

export const Panel = Object.assign(PanelRoot, { Heading });
`;

function widgetsExtending(extendsValue: string): string {
  write("package.json", { private: true, workspaces: ["packages/*"] });
  write("packages/config/package.json", { name: "@acme/config" });
  write("packages/config/library.json", {
    compilerOptions: {
      lib: ["ES2015", "DOM"],
      target: "ES2022",
      jsx: "react-jsx",
    },
  });
  write("packages/widgets/package.json", {
    name: "@acme/widgets",
    dependencies: { react: "*" },
  });
  write("packages/widgets/src/panel.tsx", PANEL);
  return write("packages/widgets/tsconfig.json", {
    extends: extendsValue,
    include: ["src"],
  });
}

async function extractWidgets(
  tsconfig: string,
): Promise<{ summaries: BehavioralSummary[]; stderr: string; output: string }> {
  const output = path.join(repo, "summaries", "widgets.json");
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const original = process.stderr.write.bind(process.stderr);
  let stderr = "";
  process.stderr.write = ((chunk: string) => {
    stderr += chunk;
    return true;
  }) as typeof process.stderr.write;
  try {
    const summaries = await extract({
      tsconfig,
      frameworks: ["react"],
      noCache: true,
      output,
    });
    return { summaries, stderr, output };
  } finally {
    process.stderr.write = original;
  }
}

const names = (summaries: readonly BehavioralSummary[]) =>
  summaries.map((summary) => summary.identity.name).sort();

describe("a package that extends a workspace config package nobody installed", () => {
  it("reads the package with the config's options", async () => {
    const tsconfig = widgetsExtending("@acme/config/library.json");

    const { summaries, stderr, output } = await extractWidgets(tsconfig);

    expect(names(summaries)).toContain("Panel");
    expect(stderr).not.toMatch(/^\s+tsconfig\s/m);
    expect(fs.existsSync(incompletenessPathFor(output))).toBe(false);
  });
});

describe("a package whose extends names a package that exists nowhere", () => {
  it("reads with TypeScript's defaults and says so in the health block and the note", async () => {
    const tsconfig = widgetsExtending("@acme/missing/library.json");

    const { summaries, stderr, output } = await extractWidgets(tsconfig);

    expect(names(summaries)).not.toContain("Panel");
    const lines = stderr
      .split("\n")
      .filter((line) => /^\s+tsconfig\s/.test(line));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      `typescript  ${tsconfig} extends @acme/missing/library.json, which doesn't resolve to anything here, so suss read the project with TypeScript's default options`,
    );
    expect(partsBeside(output, "tsconfigPartlyRead")).toEqual([
      expect.objectContaining({
        workspace: "@acme/widgets",
        directory: ".",
        language: "typescript",
        file: tsconfig,
        extends: "@acme/missing/library.json",
        code: 6053,
        message: "File '@acme/missing/library.json' not found.",
      }),
    ]);
  });

  it("carries it into check --json as a warning that leaves the run passing", async () => {
    const tsconfig = widgetsExtending("@acme/missing/library.json");
    const { output } = await extractWidgets(tsconfig);

    const report = path.join(repo, "report.json");
    const checked = checkDir({
      dir: path.dirname(output),
      json: true,
      allowEmpty: true,
      output: report,
    });

    const { run } = JSON.parse(fs.readFileSync(report, "utf8")) as {
      run: Array<{ kind: string; severity: string; description: string }>;
    };
    const finding = run.find((one) => one.kind === "tsconfigPartlyRead");
    expect(finding?.severity).toBe("warning");
    expect(finding?.description).toContain(
      `${tsconfig} extends @acme/missing/library.json`,
    );
    expect(checked.hasErrors).toBe(false);
  });
});
