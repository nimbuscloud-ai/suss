import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  AGENT_INSTRUCTION_FILES,
  type AgentInstructionTarget,
  agentInstructionFilesToUpdate,
  agentInstructionTargets,
  mergeAgentBlock,
  pointsOnlyAtAgentsMd,
  renderAgentSection,
  SUSS_SECTION_END,
  SUSS_SECTION_START,
  writeAgentInstructions,
} from "./agentInstructions.js";

import type { InitTarget } from "./initTargets.js";
import type { UnreadSource } from "./unreadSource.js";

describe("agent instruction files", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-agents-block-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function write(relative: string, contents: string): void {
    const full = path.join(dir, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, contents);
  }

  function sampleTargets(): InitTarget[] {
    return [
      {
        directory: "web",
        label: "web",
        report: {
          root: path.join(dir, "web"),
          tsconfig: path.join(dir, "web", "tsconfig.json"),
          suggestions: [
            {
              name: "react",
              packageName: "@suss/framework-react",
              because: "react in dependencies",
              kind: "framework",
              language: "typescript",
            },
            {
              name: "fetch",
              packageName: "@suss/client-web",
              because: "fetch in src/api.ts",
              kind: "client",
              language: "typescript",
            },
            {
              name: "node",
              packageName: "@suss/runtime-node",
              because: "TypeScript sources",
              kind: "effects",
              language: "typescript",
              shippedWithLanguage: true,
            },
            {
              name: "openapi",
              packageName: "@suss/contract-openapi",
              because: "an OpenAPI document at openapi.yaml",
              kind: "contract",
              file: "openapi.yaml",
            },
          ],
          languages: ["typescript"],
        },
      },
      {
        directory: "api",
        label: "api",
        report: {
          root: path.join(dir, "api"),
          tsconfig: null,
          suggestions: [
            {
              name: "fastapi",
              packageName: "@suss/framework-fastapi",
              because: "fastapi in pyproject.toml",
              kind: "framework",
              language: "python",
            },
            {
              name: "sqlalchemy",
              packageName: "@suss/framework-sqlalchemy",
              because: "sqlalchemy in pyproject.toml",
              kind: "effects",
              language: "python",
            },
          ],
          languages: ["python"],
        },
      },
      {
        directory: "billing",
        label: "billing",
        report: {
          root: path.join(dir, "billing"),
          tsconfig: null,
          suggestions: [
            {
              name: "rails",
              packageName: "@suss/framework-rails",
              because: "rails in Gemfile.lock",
              kind: "framework",
              language: "ruby",
            },
            {
              name: "activerecord",
              packageName: "@suss/framework-activerecord",
              because: "rails in Gemfile.lock",
              kind: "effects",
              language: "ruby",
            },
          ],
          languages: ["ruby"],
        },
      },
    ];
  }

  describe("documented member registry", () => {
    const entries = Object.entries(AGENT_INSTRUCTION_FILES) as Array<
      [
        AgentInstructionTarget,
        (typeof AGENT_INSTRUCTION_FILES)[AgentInstructionTarget],
      ]
    >;

    for (const [key, spec] of entries) {
      it(`documents ${key} (${spec.file}) from ${spec.sourceUrl}`, () => {
        expect(spec.agents.length).toBeGreaterThan(0);
        expect(spec.sourceUrl).toMatch(/^https:\/\//);
        if (spec.presentWhen === "directory") {
          expect(spec.directory).toBeTruthy();
        }
      });
    }
  });

  describe("target selection", () => {
    it("falls back to AGENTS.md when a repository has no instruction files", () => {
      const targets = agentInstructionTargets(dir);
      expect(targets.map((spec) => spec.file)).toEqual(["AGENTS.md"]);
    });

    it("selects every instruction file already present", () => {
      write("AGENTS.md", "# Agents\n");
      write("CLAUDE.md", "# Claude\n\nFollow the style guide.\n");
      write(".github/copilot-instructions.md", "# Copilot\n");
      write("GEMINI.md", "# Gemini\n");
      write(".windsurfrules", "Use TypeScript.\n");
      fs.mkdirSync(path.join(dir, ".cursor"), { recursive: true });
      fs.mkdirSync(path.join(dir, ".agents", "plugins", "suss"), {
        recursive: true,
      });

      const targets = agentInstructionTargets(dir);
      expect(targets.map((spec) => spec.file)).toEqual([
        "AGENTS.md",
        "CLAUDE.md",
        ".cursor/rules/suss.mdc",
        ".github/copilot-instructions.md",
        "GEMINI.md",
        ".windsurfrules",
        ".agents/plugins/suss/rules/AGENTS.md",
      ]);
    });

    it("does not select Antigravity when only .agents/skills exists", () => {
      fs.mkdirSync(path.join(dir, ".agents", "skills"), { recursive: true });

      const targets = agentInstructionTargets(dir);
      expect(targets.map((spec) => spec.file)).toEqual(["AGENTS.md"]);
    });

    it("writes a Cursor rule only when .cursor/ exists", () => {
      fs.mkdirSync(path.join(dir, ".cursor"), { recursive: true });

      const targets = agentInstructionTargets(dir);
      expect(targets.map((spec) => spec.file)).toEqual([
        ".cursor/rules/suss.mdc",
      ]);
    });

    it("skips a CLAUDE.md that only points at AGENTS.md", () => {
      write("AGENTS.md", "# Project\n");
      write("CLAUDE.md", "@AGENTS.md\n");

      const targets = agentInstructionTargets(dir);
      expect(targets.map((spec) => spec.file)).toEqual(["AGENTS.md"]);
    });

    it("skips a CLAUDE.md symlinked to AGENTS.md", () => {
      write("AGENTS.md", "# Project\n");
      fs.symlinkSync("AGENTS.md", path.join(dir, "CLAUDE.md"));

      const targets = agentInstructionTargets(dir);
      expect(targets.map((spec) => spec.file)).toEqual(["AGENTS.md"]);
    });

    it("falls back to AGENTS.md when CLAUDE.md points at a missing AGENTS.md", () => {
      write("CLAUDE.md", "See [AGENTS.md](./AGENTS.md) for instructions.\n");

      const targets = agentInstructionTargets(dir);
      expect(targets.map((spec) => spec.file)).toEqual(["AGENTS.md"]);
    });

    it("keeps a CLAUDE.md that has its own rules alongside a mention of AGENTS.md", () => {
      write("AGENTS.md", "# Shared\n");
      write(
        "CLAUDE.md",
        "# Claude\n\nSee AGENTS.md for setup.\n\n- Run vitest before committing.\n",
      );

      const targets = agentInstructionTargets(dir);
      expect(targets.map((spec) => spec.file)).toEqual([
        "AGENTS.md",
        "CLAUDE.md",
      ]);
    });
  });

  describe("pointsOnlyAtAgentsMd", () => {
    it("recognizes @AGENTS.md and short pointer notes", () => {
      expect(pointsOnlyAtAgentsMd("@AGENTS.md\n")).toBe(true);
      expect(pointsOnlyAtAgentsMd("# CLAUDE.md\n\n@./AGENTS.md\n")).toBe(true);
      expect(pointsOnlyAtAgentsMd("See AGENTS.md for instructions.\n")).toBe(
        true,
      );
      expect(pointsOnlyAtAgentsMd("Read [AGENTS.md](./AGENTS.md).\n")).toBe(
        true,
      );
    });

    it("rejects empty files and files with real instructions", () => {
      expect(pointsOnlyAtAgentsMd("")).toBe(false);
      expect(pointsOnlyAtAgentsMd("# CLAUDE.md\n")).toBe(false);
      expect(pointsOnlyAtAgentsMd("Use tabs everywhere.\n")).toBe(false);
      expect(
        pointsOnlyAtAgentsMd("See AGENTS.md.\nRun npm test.\nUse strict TS.\n"),
      ).toBe(false);
    });
  });

  describe("mergeAgentBlock", () => {
    const block = `${SUSS_SECTION_START}\nnew body\n${SUSS_SECTION_END}`;

    it("keeps every byte outside the markers untouched", () => {
      const before = "# Intro\r\n\r\nKeep exact spacing  \r\n";
      const after = "\r\n## Footer\r\nNo trailing newline";
      const existing = `${before}${SUSS_SECTION_START}\nold body\n${SUSS_SECTION_END}${after}`;

      expect(mergeAgentBlock(existing, block)).toBe(
        `${before}${block}${after}`,
      );
    });

    it("handles empty files and files with varied trailing newlines", () => {
      expect(mergeAgentBlock("", block)).toBe(`${block}\n`);
      expect(mergeAgentBlock("# Title", block)).toBe(`# Title\n\n${block}\n`);
      expect(mergeAgentBlock("# Title\n", block)).toBe(`# Title\n\n${block}\n`);
      expect(mergeAgentBlock("# Title\n\n", block)).toBe(
        `# Title\n\n${block}\n`,
      );
    });

    it("prepends front matter when creating a rule file from scratch", () => {
      expect(mergeAgentBlock(null, block, "---\nalwaysApply: true\n---")).toBe(
        `---\nalwaysApply: true\n---\n\n${block}\n`,
      );
    });
  });

  describe("renderAgentSection", () => {
    it("builds a map for TypeScript, Python and Ruby projects plus unread folders", () => {
      const unread: UnreadSource[] = [
        {
          directory: "legacy/portal",
          reasons: [
            "init does not look for projects this deep, and axios would read it; run `suss init legacy/portal`",
            "42 Vue single-file components, a format suss does not read",
          ],
        },
        {
          directory: "widgets",
          reasons: [
            "1 Svelte component, a format suss does not read",
            "custom unread reason",
          ],
        },
      ];

      const section = renderAgentSection(sampleTargets(), unread);

      expect(section).toContain(SUSS_SECTION_START);
      expect(section).toContain(SUSS_SECTION_END);
      expect(section).toContain("## suss");
      expect(section).toContain("`suss_ask`");
      expect(section).toContain("### What suss reads here");
      expect(section).toContain(
        "- `web`: react, fetch, node; contract: `web/openapi.yaml` (openapi)",
      );
      expect(section).toContain("- `api`: fastapi, sqlalchemy");
      expect(section).toContain("- `billing`: rails, activerecord");
      expect(section).toContain("### Not read by suss");
      expect(section).toContain(
        "- `legacy/portal`: deeper than init looks (axios would read it; run `suss init legacy/portal`); Vue single-file components, a format suss doesn't read",
      );
      expect(section).toContain(
        "- `widgets`: Svelte components, a format suss doesn't read; custom unread reason",
      );
      // Counts in committed files go stale on the next edit.
      expect(section).not.toContain("42 Vue");
      expect(section).not.toContain("1 Svelte");
      expect(section).toContain('npx @suss/cli ask "what calls');
      expect(section).toContain('npx @suss/cli ask "what writes');
      expect(section).toContain('npx @suss/cli ask "what does');
    });

    it("covers shared libraries, multiple contracts, generated clients, and every not-read category", () => {
      const targets: InitTarget[] = [
        {
          directory: ".",
          label: "root",
          report: {
            root: dir,
            tsconfig: null,
            suggestions: [
              {
                name: "openapi",
                packageName: "@suss/contract-openapi",
                because: "an OpenAPI document at api.yaml",
                kind: "contract",
                file: "api.yaml",
                calledThrough: "src/client",
              },
              {
                name: "prisma",
                packageName: "@suss/contract-prisma",
                because: "a Prisma schema at prisma/schema.prisma",
                kind: "contract",
                file: "prisma/schema.prisma",
              },
              {
                name: "pg",
                packageName: "@suss/framework-pg",
                because: "pg in dependencies",
                kind: "effects",
                language: "typescript",
              },
            ],
            recognizedWithoutPack: ["tRPC"],
            emptyExtracts: [
              {
                language: "python",
                packs: ["fastapi"],
                reason: "there is no Python source here for an extract to read",
              },
            ],
            emptyContracts: [
              {
                name: "openapi",
                because: "empty.yaml",
                file: "empty.yaml",
                reason:
                  "the openapi reader didn't find anything it reads there",
                warnings: [],
              },
            ],
            unread: [
              {
                where: "vendor/shared",
                reason: "this submodule is not checked out",
                aboutRepository: true,
              },
            ],
            languages: ["ruby"],
          },
        },
        {
          directory: "packages/db",
          label: "@acme/db",
          report: {
            root: path.join(dir, "packages", "db"),
            tsconfig: null,
            suggestions: [],
            sharedLibrary: { packs: ["pg", "node"], readBy: ["apps/api"] },
          },
        },
        {
          directory: "packages/orphan",
          label: "@acme/orphan",
          report: {
            root: path.join(dir, "packages", "orphan"),
            tsconfig: null,
            suggestions: [],
            sharedLibrary: { packs: ["redis"], readBy: [] },
            unread: [
              {
                where: "setup.py",
                reason: "install_requires is computed",
              },
            ],
          },
        },
      ];

      const section = renderAgentSection(targets, []);

      expect(section).toContain(
        "- `.`: contracts: `api.yaml` (openapi, client in `src/client`), `prisma/schema.prisma` (prisma)",
      );
      expect(section).toContain(
        "- `packages/db`: shared code (pg, node), read through `apps/api`",
      );
      expect(section).toContain(
        "- `.`: pg (needs a framework pack to start from)",
      );
      expect(section).toContain(
        "- `packages/orphan`: shared code (redis), not reached by any package suss reads",
      );
      expect(section).toContain(
        "- `.`: tRPC (suss doesn't have a pack for it yet)",
      );
      expect(section).toContain(
        "- `.`: Python (fastapi) skipped (there is no Python source here for an extract to read)",
      );
      expect(section).toContain(
        "- `empty.yaml`: openapi contract skipped (the openapi reader didn't find anything it reads there)",
      );
      expect(section).toContain(
        "- `vendor/shared`: this submodule is not checked out",
      );
      expect(section).toContain(
        "- `packages/orphan/setup.py`: install_requires is computed",
      );
      expect(section).toContain("- `.`: Ruby code without a matching pack");
    });
  });

  describe("writeAgentInstructions", () => {
    it("creates AGENTS.md when none exist and leaves it byte-identical on rerun", () => {
      const targets = sampleTargets();

      const first = writeAgentInstructions(dir, targets, []);
      expect(first).toEqual([
        {
          file: "AGENTS.md",
          status: "created",
          text: "Wrote AGENTS.md with the suss section.",
        },
      ]);
      const content = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
      expect(content).toContain(SUSS_SECTION_START);
      expect(content).toContain(SUSS_SECTION_END);

      expect(agentInstructionFilesToUpdate(dir, targets, [])).toEqual([]);

      const second = writeAgentInstructions(dir, targets, []);
      expect(second).toEqual([
        {
          file: "AGENTS.md",
          status: "unchanged",
          text: "Kept AGENTS.md (suss section is already up to date).",
        },
      ]);
      expect(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8")).toBe(
        content,
      );
    });

    it("preserves surrounding text byte for byte in AGENTS.md and CLAUDE.md", () => {
      const agentsBefore = "# Agents\n\nCustom rule one.\n\n";
      const agentsAfter = "\n\n## More\nKeep this untouched.";
      write(
        "AGENTS.md",
        `${agentsBefore}${SUSS_SECTION_START}\nstale\n${SUSS_SECTION_END}${agentsAfter}`,
      );
      const claudeBefore = "# Claude\n\nKeep this exact line.\n";
      write("CLAUDE.md", claudeBefore);

      const results = writeAgentInstructions(dir, sampleTargets(), []);

      expect(results.map((r) => [r.file, r.status])).toEqual([
        ["AGENTS.md", "updated"],
        ["CLAUDE.md", "updated"],
      ]);

      const agentsNow = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
      expect(agentsNow.startsWith(agentsBefore)).toBe(true);
      expect(agentsNow.endsWith(agentsAfter)).toBe(true);
      expect(agentsNow).not.toContain("stale");

      const claudeNow = fs.readFileSync(path.join(dir, "CLAUDE.md"), "utf8");
      expect(
        claudeNow.startsWith(`${claudeBefore}\n${SUSS_SECTION_START}`),
      ).toBe(true);
    });

    it("writes .cursor/rules/suss.mdc with alwaysApply front matter when .cursor/ exists", () => {
      fs.mkdirSync(path.join(dir, ".cursor"), { recursive: true });

      const results = writeAgentInstructions(dir, sampleTargets(), []);

      expect(results.map((r) => [r.file, r.status])).toEqual([
        [".cursor/rules/suss.mdc", "created"],
      ]);
      const rule = fs.readFileSync(
        path.join(dir, ".cursor", "rules", "suss.mdc"),
        "utf8",
      );
      expect(
        rule.startsWith("---\nalwaysApply: true\n---\n\n<!-- suss:start -->"),
      ).toBe(true);
    });

    it("writes .agents/plugins/suss/rules/AGENTS.md when .agents/plugins/suss/ exists", () => {
      fs.mkdirSync(path.join(dir, ".agents", "plugins", "suss"), {
        recursive: true,
      });

      const results = writeAgentInstructions(dir, sampleTargets(), []);

      expect(results.map((r) => [r.file, r.status])).toEqual([
        [".agents/plugins/suss/rules/AGENTS.md", "created"],
      ]);
      const rule = fs.readFileSync(
        path.join(dir, ".agents", "plugins", "suss", "rules", "AGENTS.md"),
        "utf8",
      );
      expect(rule).toContain("## suss");
      expect(rule).toContain("- `web`: react, fetch, node");
    });
  });
});
