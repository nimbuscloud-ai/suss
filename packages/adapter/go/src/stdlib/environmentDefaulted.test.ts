import { afterAll, describe, expect, it } from "vitest";

import { factCallOps, factReadOps } from "@suss/recognize/ops";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { nodeKey } from "../facts/names.js";
import { environmentReads } from "./environment.js";

afterAll(removePackProjects);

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
    const source = at.source;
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
