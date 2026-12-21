import { afterAll, describe, expect, it } from "vitest";

import { factCallOps, factReadOps } from "@suss/recognize/ops";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { copingAt } from "../defaulted.js";
import { goNodeAt } from "../factSource.js";
import { nodeKey } from "../facts/names.js";
import { environmentReads } from "./environment.js";

import type { PackProject } from "../__fixtures__/packProject.js";
import type { GoFactSource } from "../factSource.js";

afterAll(removePackProjects);

/**
 * The fact source with the defaulted rule behind `defaultedAt` and
 * `fallbackOf`, as the Go fact source states them.
 */
function withCoping(at: PackProject, file: string): GoFactSource {
  const coping = (key: string) => {
    const node = goNodeAt(at.db, key);
    return node === null
      ? null
      : copingAt(node, { names: at.names(file), source: at.source });
  };
  return {
    ...at.source,
    defaultedAt: (key) => coping(key)?.coping === "defaulted",
    fallbackOf: (key) => {
      const fallback = coping(key)?.fallback ?? null;
      return fallback === null ? null : nodeKey(at.path(file), fallback);
    },
  };
}

describe("the environment chain with the defaulted rule", () => {
  it("records a read with a default the program writes as defaulted, with the default", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"errors"
	"os"
)

func load() (string, string, error) {
	base := os.Getenv("ORDERS_URL")
	if base == "" {
		base = "http://localhost:8080"
	}
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		return "", "", errors.New("DATABASE_URL is required")
	}
	return base, dsn, nil
}
`,
    });
    const source = withCoping(at, "main.go");
    const effects = ["ORDERS_URL", "DATABASE_URL"].flatMap((name) => {
      const call = at.node(
        "main.go",
        `os.Getenv("${name}")`,
        "call_expression",
      );
      const key = nodeKey(at.path("main.go"), call);
      return (
        environmentReads(call, {
          read: factReadOps(key, source),
          ops: factCallOps(key, source),
        }) ?? []
      ).map((effect) =>
        effect.type === "interaction" ? effect.interaction : null,
      );
    });
    expect(effects).toEqual([
      {
        class: "config-read",
        name: "ORDERS_URL",
        defaulted: true,
        default: "http://localhost:8080",
      },
      {
        class: "config-read",
        name: "DATABASE_URL",
        defaulted: false,
      },
    ]);
  });
});
