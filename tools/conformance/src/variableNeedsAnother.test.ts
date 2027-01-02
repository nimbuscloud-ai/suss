/**
 * A read under `if DB_TYPE` doesn't happen in a deployment that leaves
 * DB_TYPE out, so the check doesn't report it. The same programs in every
 * language that suss follows, each function with one way to write the test.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { runtimeConfigBinding } from "@suss/behavioral-ir";
import { checkAll } from "@suss/checker";
import { extract } from "@suss/cli";

import type { BehavioralSummary } from "@suss/behavioral-ir";

type Language = "typescript" | "python" | "ruby" | "go";

interface Program {
  readonly file: string;
  readonly packs: readonly string[];
  /** What the file starts and ends with. */
  readonly around: readonly [start: string, end: string];
  /** One function for each way to write the test, each with a read of `X_<WAY>`. */
  readonly ways: Readonly<Record<string, string>>;
}

/** The ways in which the read doesn't happen without TYPE. */
const NEEDS_TYPE = [
  "X_SET",
  "X_EQUALS",
  "X_KEPT",
  "X_LEFT_BEFORE",
  "X_NESTED",
  "X_BOTH",
];

/** The ways in which it does happen, or in which that depends on something else. */
const STILL_READ = [
  "X_NOT_SET",
  "X_ELSE",
  "X_EITHER",
  "X_OTHER_VALUE",
  "X_DEFAULT",
  "X_SET_LATER",
];

const PROGRAMS: Record<Language, Program> = {
  typescript: {
    file: "main.ts",
    packs: ["node"],
    around: ['import { connect } from "node:net";\n', ""],
    ways: {
      X_SET: `export function set() {
  if (process.env.TYPE) {
    connect(process.env.X_SET!);
  }
}`,
      X_EQUALS: `export function equals() {
  if (process.env.TYPE === "s3") {
    connect(process.env.X_EQUALS!);
  }
}`,
      X_KEPT: `export function kept() {
  const kind = process.env.TYPE;
  if (kind) {
    connect(process.env.X_KEPT!);
  }
}`,
      X_LEFT_BEFORE: `export function leftBefore() {
  if (!process.env.TYPE) {
    return;
  }
  connect(process.env.X_LEFT_BEFORE!);
}`,
      X_NESTED: `export function nested(ready: boolean) {
  if (process.env.TYPE) {
    if (ready) {
      connect(process.env.X_NESTED!);
    }
  }
}`,
      X_BOTH: `export function both(ready: boolean) {
  if (ready && process.env.TYPE) {
    connect(process.env.X_BOTH!);
  }
}`,
      X_NOT_SET: `export function notSet() {
  if (!process.env.TYPE) {
    connect(process.env.X_NOT_SET!);
  }
}`,
      X_ELSE: `export function otherwise() {
  if (process.env.TYPE) {
    connect("localhost");
  } else {
    connect(process.env.X_ELSE!);
  }
}`,
      X_EITHER: `export function either(ready: boolean) {
  if (ready || process.env.TYPE) {
    connect(process.env.X_EITHER!);
  }
}`,
      X_OTHER_VALUE: `export function otherValue() {
  if (process.env.TYPE !== "s3") {
    connect(process.env.X_OTHER_VALUE!);
  }
}`,
      X_DEFAULT: `export function withDefault() {
  const kind = process.env.TYPE ?? "s3";
  if (kind === "s3") {
    connect(process.env.X_DEFAULT!);
  }
}`,
      X_SET_LATER: `let later = process.env.TYPE;
export function choose() {
  later = "s3";
}
export function setLater() {
  if (later) {
    connect(process.env.X_SET_LATER!);
  }
}`,
    },
  },
  python: {
    file: "main.py",
    packs: ["httpx"],
    around: ["import os\n", ""],
    ways: {
      X_SET: `def set():
    if os.environ.get("TYPE"):
        open(os.environ["X_SET"])
`,
      X_EQUALS: `def equals():
    if os.getenv("TYPE") == "s3":
        open(os.environ["X_EQUALS"])
`,
      X_KEPT: `def kept():
    kind = os.environ.get("TYPE")
    if kind:
        open(os.environ["X_KEPT"])
`,
      X_LEFT_BEFORE: `def left_before():
    if os.environ.get("TYPE") is None:
        return
    open(os.environ["X_LEFT_BEFORE"])
`,
      X_NESTED: `def nested(ready):
    if os.environ.get("TYPE"):
        if ready:
            open(os.environ["X_NESTED"])
`,
      X_BOTH: `def both(ready):
    if ready and os.environ.get("TYPE"):
        open(os.environ["X_BOTH"])
`,
      X_NOT_SET: `def not_set():
    if not os.environ.get("TYPE"):
        open(os.environ["X_NOT_SET"])
`,
      X_ELSE: `def otherwise():
    if os.environ.get("TYPE"):
        open("local")
    else:
        open(os.environ["X_ELSE"])
`,
      X_EITHER: `def either(ready):
    if ready or os.environ.get("TYPE"):
        open(os.environ["X_EITHER"])
`,
      X_OTHER_VALUE: `def other_value():
    if os.environ.get("TYPE") != "s3":
        open(os.environ["X_OTHER_VALUE"])
`,
      X_DEFAULT: `def with_default():
    if os.environ.get("TYPE", "s3") == "s3":
        open(os.environ["X_DEFAULT"])
`,
      X_SET_LATER: `later = os.environ.get("TYPE")

def choose():
    global later
    later = "s3"

def set_later():
    if later:
        open(os.environ["X_SET_LATER"])
`,
    },
  },
  ruby: {
    file: "main.rb",
    packs: ["rails"],
    around: ["class App\n", "end\n"],
    ways: {
      X_SET: `  def set
    File.read(ENV["X_SET"]) if ENV["TYPE"]
  end
`,
      X_EQUALS: `  def equals
    if ENV["TYPE"] == "s3"
      File.read(ENV["X_EQUALS"])
    end
  end
`,
      X_KEPT: `  def kept
    kind = ENV["TYPE"]
    File.read(ENV["X_KEPT"]) if kind.present?
  end
`,
      X_LEFT_BEFORE: `  def left_before
    return if ENV["TYPE"].nil?

    File.read(ENV["X_LEFT_BEFORE"])
  end
`,
      X_NESTED: `  def nested(ready)
    if ENV["TYPE"]
      File.read(ENV["X_NESTED"]) if ready
    end
  end
`,
      X_BOTH: `  def both(ready)
    File.read(ENV["X_BOTH"]) if ready && ENV["TYPE"]
  end
`,
      X_NOT_SET: `  def not_set
    File.read(ENV["X_NOT_SET"]) unless ENV["TYPE"]
  end
`,
      X_ELSE: `  def otherwise
    if ENV["TYPE"]
      File.read("local")
    else
      File.read(ENV["X_ELSE"])
    end
  end
`,
      X_EITHER: `  def either(ready)
    File.read(ENV["X_EITHER"]) if ready || ENV["TYPE"]
  end
`,
      X_OTHER_VALUE: `  def other_value
    File.read(ENV["X_OTHER_VALUE"]) if ENV["TYPE"] != "s3"
  end
`,
      X_DEFAULT: `  def with_default
    File.read(ENV["X_DEFAULT"]) if ENV.fetch("TYPE", "s3") == "s3"
  end
`,
      X_SET_LATER: `  $later = ENV["TYPE"]

  def choose
    $later = "s3"
  end

  def set_later
    File.read(ENV["X_SET_LATER"]) if $later
  end
`,
    },
  },
  go: {
    file: "main.go",
    packs: ["go-net-http"],
    around: [
      'package main\n\nimport "os"\n',
      `func main() {
	ready := len(os.Args) > 1
	Set()
	Equals()
	Kept()
	LeftBefore()
	Nested(ready)
	Both(ready)
	NotSet()
	Otherwise()
	Either(ready)
	OtherValue()
	WithDefault()
	Choose()
	SetLater()
}
`,
    ],
    ways: {
      X_SET: `func Set() {
	if os.Getenv("TYPE") != "" {
		os.ReadFile(os.Getenv("X_SET"))
	}
}
`,
      X_EQUALS: `func Equals() {
	if os.Getenv("TYPE") == "s3" {
		os.ReadFile(os.Getenv("X_EQUALS"))
	}
}
`,
      X_KEPT: `func Kept() {
	kind := os.Getenv("TYPE")
	if kind != "" {
		os.ReadFile(os.Getenv("X_KEPT"))
	}
}
`,
      X_LEFT_BEFORE: `func LeftBefore() {
	if os.Getenv("TYPE") == "" {
		return
	}
	os.ReadFile(os.Getenv("X_LEFT_BEFORE"))
}
`,
      X_NESTED: `func Nested(ready bool) {
	if os.Getenv("TYPE") != "" {
		if ready {
			os.ReadFile(os.Getenv("X_NESTED"))
		}
	}
}
`,
      X_BOTH: `func Both(ready bool) {
	if ready && os.Getenv("TYPE") != "" {
		os.ReadFile(os.Getenv("X_BOTH"))
	}
}
`,
      X_NOT_SET: `func NotSet() {
	if os.Getenv("TYPE") == "" {
		os.ReadFile(os.Getenv("X_NOT_SET"))
	}
}
`,
      X_ELSE: `func Otherwise() {
	if os.Getenv("TYPE") != "" {
		os.ReadFile("local")
	} else {
		os.ReadFile(os.Getenv("X_ELSE"))
	}
}
`,
      X_EITHER: `func Either(ready bool) {
	if ready || os.Getenv("TYPE") != "" {
		os.ReadFile(os.Getenv("X_EITHER"))
	}
}
`,
      X_OTHER_VALUE: `func OtherValue() {
	if os.Getenv("TYPE") != "s3" {
		os.ReadFile(os.Getenv("X_OTHER_VALUE"))
	}
}
`,
      X_DEFAULT: `func WithDefault() {
	kind := os.Getenv("TYPE")
	if kind == "" {
		kind = "s3"
	}
	if kind == "s3" {
		os.ReadFile(os.Getenv("X_DEFAULT"))
	}
}
`,
      X_SET_LATER: `var later = os.Getenv("TYPE")

func Choose() { later = "s3" }

func SetLater() {
	if later != "" {
		os.ReadFile(os.Getenv("X_SET_LATER"))
	}
}
`,
    },
  },
};

interface PaymentPrograms {
  /** The program works without payments. */
  readonly optional: string;
  /** The program throws when the payments aren't the ones it knows. */
  readonly required: string;
}

/** The first variable is only compared, and the second one is only read when that comparison is true. */
const PAYMENTS: Record<Language, PaymentPrograms> = {
  typescript: {
    optional: `import { connect } from "node:net";
export function pay() {
  if (process.env.PAYMENTS === "stripe") {
    connect(process.env.STRIPE_API_KEY!);
  }
}`,
    required: `import { connect } from "node:net";
export function pay() {
  if (process.env.PAYMENTS !== "stripe") {
    throw new Error("only stripe is supported");
  }
  connect(process.env.STRIPE_API_KEY!);
}`,
  },
  python: {
    optional: `import os

def pay():
    if os.environ.get("PAYMENTS") == "stripe":
        open(os.environ["STRIPE_API_KEY"])
`,
    required: `import os

def pay():
    if os.environ.get("PAYMENTS") != "stripe":
        raise ValueError("only stripe is supported")
    open(os.environ["STRIPE_API_KEY"])
`,
  },
  ruby: {
    optional: `class App
  def pay
    if ENV["PAYMENTS"] == "stripe"
      File.read(ENV["STRIPE_API_KEY"])
    end
  end
end
`,
    required: `class App
  def pay
    raise "only stripe is supported" if ENV["PAYMENTS"] != "stripe"

    File.read(ENV["STRIPE_API_KEY"])
  end
end
`,
  },
  go: {
    optional: `package main

import "os"

func main() {
	if os.Getenv("PAYMENTS") == "stripe" {
		os.ReadFile(os.Getenv("STRIPE_API_KEY"))
	}
}
`,
    required: `package main

import "os"

func main() {
	if os.Getenv("PAYMENTS") != "stripe" {
		panic("only stripe is supported")
	}
	os.ReadFile(os.Getenv("STRIPE_API_KEY"))
}
`,
  },
};

const folders: string[] = [];

afterAll(() => {
  for (const folder of folders) {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** One file with every way to write the test. */
function everyWay(language: Language): string {
  const { around, ways } = PROGRAMS[language];
  const [start, end] = around;
  return [start, ...Object.values(ways), end].join("\n");
}

async function summariesOf(
  language: Language,
  text: string,
): Promise<BehavioralSummary[]> {
  const { file, packs } = PROGRAMS[language];
  const dir = mkdtempSync(path.join(tmpdir(), "suss-needs-another-"));
  folders.push(dir);
  writeFileSync(path.join(dir, file), text);
  if (language === "python" || language === "ruby") {
    // Nothing in the program calls its functions, so the project lists the file as public.
    writeFileSync(
      path.join(dir, "suss.json"),
      JSON.stringify({ modules: [{ name: "app", root: ".", public: file }] }),
    );
  }

  if (language === "typescript") {
    writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true }, include: ["*.ts"] }),
    );
  }
  return extract({
    dir,
    lang: language,
    frameworks: [...packs],
    output: path.join(dir, "code.json"),
    noCache: true,
    allowEmpty: true,
    quiet: true,
  });
}

/** A deployment of everything in the folder that sets these variables. */
function deployment(
  envVars: string[],
  confidence: BehavioralSummary["confidence"],
): BehavioralSummary {
  return {
    kind: "library",
    location: {
      file: "template.yaml",
      range: { start: 1, end: 1 },
      exportName: null,
    },
    identity: {
      name: "app",
      exportPath: null,
      boundaryBinding: runtimeConfigBinding({
        recognition: "cloudformation",
        deploymentTarget: "lambda",
        instanceName: "app",
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence,
    metadata: {
      runtimeContract: { envVars },
      codeScope: { kind: "codeUri", path: "." },
    },
  };
}

const DECLARED = { source: "declared", level: "high" } as const;

/** The variables that the check reports, apart from TYPE. Every function counts as one that the deployment starts. */
function reported(
  code: readonly BehavioralSummary[],
  runtime: BehavioralSummary,
): string[] {
  const started = code.map((one) => ({ ...one, kind: "handler" as const }));
  const { findings } = checkAll([...started, runtime]);
  return findings
    .filter(({ kind }) => kind === "boundaryFieldUnknown")
    .flatMap(({ consumer }) => consumer.field ?? [])
    .filter((name) => name !== "TYPE")
    .sort();
}

describe.each(Object.keys(PROGRAMS) as Language[])(
  "a variable that's only read when another one is set, in %s",
  (language) => {
    it("is only reported where the program reads it without the other one", async () => {
      const code = await summariesOf(language, everyWay(language));
      expect(Object.keys(PROGRAMS[language].ways).sort()).toEqual(
        [...NEEDS_TYPE, ...STILL_READ].sort(),
      );
      expect(reported(code, deployment([], DECLARED))).toEqual(
        [...STILL_READ].sort(),
      );
    });

    it("is reported when the deployment sets the other one, or may set it", async () => {
      const code = await summariesOf(language, everyWay(language));
      const all = [...NEEDS_TYPE, ...STILL_READ].sort();
      expect(reported(code, deployment(["TYPE"], DECLARED))).toEqual(all);
      const incomplete = { source: "declared", level: "low" } as const;
      expect(reported(code, deployment([], incomplete))).toEqual(all);
    });

    it("isn't needed, and neither is the one it depends on, when the program works without both", async () => {
      const code = await summariesOf(language, PAYMENTS[language].optional);
      expect(reported(code, deployment([], DECLARED))).toEqual([]);
      expect(reported(code, deployment(["PAYMENTS"], DECLARED))).toEqual([
        "STRIPE_API_KEY",
      ]);
    });

    it("waits for the one it depends on, when the program throws without that", async () => {
      const code = await summariesOf(language, PAYMENTS[language].required);
      expect(reported(code, deployment([], DECLARED))).toEqual(["PAYMENTS"]);
      expect(reported(code, deployment(["PAYMENTS"], DECLARED))).toEqual([
        "STRIPE_API_KEY",
      ]);
    });
  },
);
