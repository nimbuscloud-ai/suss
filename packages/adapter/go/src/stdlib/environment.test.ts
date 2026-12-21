import { afterAll, describe, expect, it } from "vitest";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { goEnvironmentReads } from "./dispatch.js";
import { environmentReadAt } from "./environmentRead.js";

import type { Effect } from "@suss/behavioral-ir";

afterAll(removePackProjects);

async function readsIn(
  files: Record<string, string>,
  file: string,
  fn: string,
) {
  const at = await packProject(files);
  const node = at.node(file, `func ${fn}`, "function_declaration");
  return goEnvironmentReads(node, at.path(file), at.db).map(({ effect }) =>
    interactionOf(effect),
  );
}

function interactionOf(effect: Effect) {
  return effect.type === "interaction"
    ? { callee: effect.callee, ...effect.interaction }
    : null;
}

describe("the environment chain", () => {
  it("reads os.Getenv and os.LookupEnv as config reads named after the variable", async () => {
    expect(
      await readsIn(
        {
          "main.go": `package main

import "os"

func load() string {
	v, _ := os.LookupEnv("SHIP_REGION")
	return os.Getenv("SHIP_TOKEN") + v
}
`,
        },
        "main.go",
        "load",
      ),
    ).toEqual([
      {
        callee: 'os.LookupEnv("SHIP_REGION")',
        class: "config-read",
        name: "SHIP_REGION",
        defaulted: false,
      },
      {
        callee: 'os.Getenv("SHIP_TOKEN")',
        class: "config-read",
        name: "SHIP_TOKEN",
        defaulted: false,
      },
    ]);
  });

  it("reads os through an import under another name, and leaves a project function called Getenv alone", async () => {
    expect(
      await readsIn(
        {
          "main.go": `package main

import (
	sys "os"

	"example.com/app/vault"
)

func load() string {
	return sys.Getenv("SHIP_TOKEN") + vault.Getenv("SHIP_SECRET")
}
`,
          "vault/vault.go": `package vault

func Getenv(name string) string { return name }
`,
        },
        "main.go",
        "load",
      ),
    ).toEqual([
      {
        callee: 'sys.Getenv("SHIP_TOKEN")',
        class: "config-read",
        name: "SHIP_TOKEN",
        defaulted: false,
      },
    ]);
  });

  it("leaves a function literal's reads to the literal's own unit", async () => {
    expect(
      await readsIn(
        {
          "main.go": `package main

import "os"

func load() func() string {
	return func() string { return os.Getenv("SHIP_LATER") }
}
`,
        },
        "main.go",
        "load",
      ),
    ).toEqual([]);
  });

  it("says two calls read the same variable when they pass the same key", async () => {
    const at = await packProject({
      "main.go": `package main

import "os"

func twice(name string) bool {
	mode, _ := os.LookupEnv("SHIP_MODE")
	return os.Getenv("SHIP_MODE") == mode && os.Getenv(name) != ""
}
`,
    });
    const read = (text: string) =>
      environmentReadAt(
        at.node("main.go", text, "call_expression"),
        at.path("main.go"),
        at.source,
      );
    expect(
      environmentReadAt(
        at.node("main.go", "mode", "identifier"),
        at.path("main.go"),
        at.source,
      ),
    ).toBeNull();
    expect([
      read("os.LookupEnv(")?.entry,
      read('os.Getenv("SHIP_MODE")')?.entry,
    ]).toEqual(["SHIP_MODE", "SHIP_MODE"]);
    expect([
      read("os.Getenv(name)")?.entry,
      read("os.Getenv(name)")?.keySource,
    ]).toEqual([null, "name"]);
  });

  it("reads a key from a constant as a read with no name", async () => {
    expect(
      await readsIn(
        {
          "main.go": `package main

import "os"

const tokenEnv = "SHIP_TOKEN"

func load() string {
	return os.Getenv(tokenEnv)
}
`,
        },
        "main.go",
        "load",
      ),
    ).toEqual([
      {
        callee: "os.Getenv(tokenEnv)",
        class: "config-read",
        name: null,
        defaulted: false,
      },
    ]);
  });
});
