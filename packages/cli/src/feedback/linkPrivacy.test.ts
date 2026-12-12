/**
 * The feedback helper depends on one claim: nothing from the user's code
 * reaches a feedback link. Each case builds a finding, a summary, `needs` lines
 * and an error out of made-up identifiers, paths, routes, table names
 * and private package names, hands them to the helper the way each
 * caller does, and looks for any of those strings in what goes to
 * GitHub: the link, the Ideas search, the title, and the offer printed
 * around them. The ceiling is zero.
 *
 * The names are built from syllables that appear nowhere in suss's own
 * vocabulary, so a match on any five characters of one is a leak and
 * never a coincidence.
 */

import { beforeAll, describe, expect, it } from "vitest";

import { FINDING_KINDS, RUN_FINDING_KINDS } from "@suss/behavioral-ir";

import { feedbackCommand } from "./feedbackCommand.js";
import {
  FEEDBACK_KINDS,
  feedbackAfterFindings,
  feedbackFor,
} from "./feedbackFor.js";
import { loadKnownLibraries } from "./knownLibraries.js";

import type { Feedback, FeedbackFacts, FeedbackKind } from "./feedbackFor.js";
import type { KnownLibraries } from "./knownLibraries.js";

const CASES = 150;
const WINDOW = 5;
const SYLLABLES = [
  "zor",
  "blax",
  "quim",
  "vesk",
  "trul",
  "dorn",
  "plix",
  "wemb",
  "grav",
  "yott",
];
const PRIVATE_PACKAGE = "@acme-internal/ledger";

/** A small seeded generator, so a failing case can run again from its seed. */
function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One made-up case, and every string in it that must stay off GitHub. */
function hostileCase(seed: number): {
  facts: Required<Omit<FeedbackFacts, "error">> & { error: unknown };
  secrets: string[];
} {
  const random = generator(seed);
  const pick = <T>(items: readonly T[]): T =>
    items[Math.floor(random() * items.length)] as T;
  const word = (): string =>
    Array.from({ length: 2 + Math.floor(random() * 2) }, () =>
      pick(SYLLABLES),
    ).join("");
  const camel = (): string =>
    `${word()}${word().replace(/^./, (c) => c.toUpperCase())}`;
  const snake = (): string => `${word()}_${word()}`;
  const suffix = pick([".ts", ".tsx", ".py", ".rb"]);

  const secrets: string[] = [];
  const keep = (value: string): string => {
    secrets.push(value);
    return value;
  };
  const file = keep(`/Users/${word()}/${word()}/${camel()}${suffix}`);
  const relativeFile = keep(`${word()}/${snake()}${suffix}`);
  const route = keep(`/${word()}/:${camel()}Id/${word()}`);
  const table = keep(`${snake()}s`);
  const unit = keep(camel());
  const field = keep(camel());
  const envVar = keep(`${snake().toUpperCase()}_TOKEN`);
  const scoped = keep(`@${word()}-${word()}/${word()}`);
  keep(PRIVATE_PACKAGE);

  const finding = {
    kind: pick([...FINDING_KINDS, ...RUN_FINDING_KINDS, keep(camel())]),
    severity: pick(["error", "warning", "info", keep(word())]),
    description: `${unit} reads ${field} from ${route}, and ${table} has no ${field}. It imports ${PRIVATE_PACKAGE} and reads ${envVar}.`,
    remedy: `Run suss extract in ${relativeFile}.`,
    boundary: {
      transport: "http",
      semantics: { name: "rest", method: "GET", path: route },
      recognition: scoped,
    },
    provider: {
      summary: `${relativeFile}::${unit}`,
      field,
      location: { file, range: { start: 3, end: 9 }, exportName: unit },
    },
    consumer: {
      summary: `${file}::${camel()}`,
      location: {
        file: relativeFile,
        range: { start: 12, end: 30 },
        exportName: null,
      },
    },
    cause: `${unit} in ${file} returns ${field}`,
    at: [
      {
        boundary: `GET ${route}`,
        description: `${unit} reads ${field} from ${route}`,
        provider: `${relativeFile}::${unit} (${file}:3)`,
        consumer: `${file}::${camel()} (${relativeFile}:12)`,
      },
    ],
  };
  const error = pick<unknown>([
    Object.assign(new Error(`Cannot read ${field} of ${table}`), {
      stack: `Error: Cannot read ${field} of ${table}\n    at ${unit} (${file}:3:7)\n    at ${PRIVATE_PACKAGE}/dist/index.js:1:1`,
    }),
    `${unit} failed in ${file}`,
    { toString: () => `${scoped} broke at ${route}` },
  ]);
  return {
    secrets,
    facts: {
      finding,
      error,
      library: pick([PRIVATE_PACKAGE, scoped, unit, ` ${table} `]),
      language: pick(["typescript", "Python", "ruby", keep(word())]),
      findingKind: pick([finding.kind, keep(camel())]),
      severity: pick([finding.severity, keep(word())]),
      what: `${unit} at ${file} returns ${field}, and suss said nothing about ${route}.`,
      command: `suss check --dir ${file} -f ${scoped}`,
      needs: [
        `suss has no pack for ${PRIVATE_PACKAGE}, which ${relativeFile} imports.`,
        `Nothing reads ${table} through ${envVar}.`,
      ],
      summary: {
        kind: "handler",
        identity: { name: unit, id: `${relativeFile}::${unit}` },
        location: { file, range: { start: 3, end: 9 }, exportName: unit },
        boundary: { transport: "http", semantics: { path: route } },
      },
    },
  };
}

/** What the person sees go to GitHub, and what the CLI prints around it. */
function outgoing(
  report: Pick<Feedback, "link" | "search" | "title" | "offer" | "filled">,
): string[] {
  const links = [report.link, report.search ?? ""];
  return [
    ...links,
    ...links.map((link) => (link === "" ? "" : decodeURIComponent(link))),
    ...links.flatMap((link) =>
      link === "" ? [] : [...new URL(link).searchParams.values()],
    ),
    report.title,
    report.offer,
    JSON.stringify(report.filled),
  ];
}

/** Every five-character piece of every secret that turns up in the outgoing text. */
function leaks(texts: readonly string[], secrets: readonly string[]): string[] {
  const found = new Set<string>();
  for (const secret of secrets) {
    for (let start = 0; start + WINDOW <= secret.length; start++) {
      const piece = secret.slice(start, start + WINDOW);
      if (texts.some((text) => text.includes(piece))) {
        found.add(`"${piece}" of "${secret}"`);
      }
    }
  }
  return [...found];
}

/** Runs `suss feedback` as a person would, and reads back what it printed as JSON. */
async function fromCommand(args: string[]): Promise<unknown> {
  const printed: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string) => {
    printed.push(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    await feedbackCommand([...args, "--json"]);
  } finally {
    process.stdout.write = write;
  }
  return JSON.parse(printed.join(""));
}

let known: KnownLibraries;

beforeAll(async () => {
  known = await loadKnownLibraries();
});

describe("a feedback link", () => {
  it("has none of the made-up names it was given, from the helper itself, for every kind", () => {
    const found: string[] = [];
    for (let seed = 1; seed <= CASES; seed++) {
      const { facts, secrets } = hostileCase(seed);
      for (const kind of FEEDBACK_KINDS) {
        found.push(
          ...leaks(outgoing(feedbackFor(kind, facts, known)), secrets).map(
            (leak) => `seed ${seed}, ${kind}: ${leak}`,
          ),
        );
      }
    }
    expect(found).toEqual([]);
  });

  it("has none of them from the callers: the crash handlers, the line after check, and the needs offer", () => {
    const found: string[] = [];
    for (let seed = 1; seed <= CASES; seed++) {
      const { facts, secrets } = hostileCase(seed);
      const reports: Array<
        [
          string,
          Pick<Feedback, "link" | "search" | "title" | "offer" | "filled">,
        ]
      > = [
        [
          "the CLI's and the MCP server's crash handler",
          feedbackFor("crash", { error: facts.error }, known),
        ],
        [
          "the needs offer",
          feedbackFor(
            "support-request",
            { library: facts.library, needs: facts.needs },
            known,
          ),
        ],
      ];
      const afterCheck = feedbackAfterFindings([facts.finding]) ?? "";
      found.push(
        ...reports.flatMap(([caller, report]) =>
          leaks(outgoing(report), secrets).map(
            (leak) => `seed ${seed}, ${caller}: ${leak}`,
          ),
        ),
        ...leaks([afterCheck], secrets).map(
          (leak) => `seed ${seed}, the line after check: ${leak}`,
        ),
      );
    }
    expect(found).toEqual([]);
  });

  it("has none of them from `suss feedback`, which the plugin and the Action call", async () => {
    const found: string[] = [];
    for (let seed = 1; seed <= CASES / 5; seed++) {
      const { facts, secrets } = hostileCase(seed);
      const flags = [
        "--library",
        facts.library,
        "--language",
        facts.language,
        "--finding-kind",
        facts.findingKind,
        "--severity",
        facts.severity,
      ];
      const every = (await fromCommand(flags)) as Record<
        FeedbackKind,
        Feedback
      >;
      for (const kind of FEEDBACK_KINDS) {
        const one = (await fromCommand([kind, ...flags])) as Feedback;
        found.push(
          ...leaks([...outgoing(one), ...outgoing(every[kind])], secrets).map(
            (leak) => `seed ${seed}, suss feedback ${kind}: ${leak}`,
          ),
        );
      }
    }
    expect(found).toEqual([]);
  });

  it("catches a leak when one is there, so the zero above means something", () => {
    const { facts, secrets } = hostileCase(7);
    const report = feedbackFor("wrong-finding", facts, known);
    const leaked = {
      ...report,
      link: `${report.link}&about=${encodeURIComponent(facts.what)}`,
    };
    expect(leaks(outgoing(leaked), secrets).length).toBeGreaterThan(0);
  });
});
