/**
 * Conformance tests for a project's own HTTP helpers.
 *
 * Extracts each of the 36 plain source programs (12 cases x 3 languages)
 * with `suss`, grades extracted client requests and `suss ask` caller
 * attribution against runtime-recorded `client-helpers/recorded.json`, and
 * enforces `client-helpers/bugs.json` (failing on any unlisted miss/wrong
 * result, changed detail, or listed bug that has become `right`).
 */

import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  caseDir,
  extractClientCalls,
  gradeHelperCase,
  HELPER_CASES,
  HELPER_LANGUAGES,
  HELPER_RUNNERS,
  readHelperBugs,
  readRecordedFile,
} from "./clientHelpers.js";
import {
  askQuestion,
  extractCopy,
  removeRunDirectory,
  runDirectory,
} from "./suss.js";

import type {
  ExtractedCall,
  HelperCaseSpec,
  RecordedRequest,
} from "./clientHelpers.js";
import type { AskJson } from "./suss.js";

describe("gradeHelperCase", () => {
  const plainSpec: HelperCaseSpec = {
    name: "plain-param",
    description: "test",
    helpers: ["load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  };
  const recorded: readonly RecordedRequest[] = [
    { caller: "orders", method: "GET", path: "/orders" },
    { caller: "users", method: "GET", path: "/users" },
  ];

  it("marks high-confidence caller matches with allowed unread helper as right", () => {
    const extracted: ExtractedCall[] = [
      {
        unit: "load",
        method: "GET",
        path: null,
        confidence: "high",
      },
      {
        unit: "orders",
        method: "GET",
        path: "/orders",
        confidence: "high",
      },
      {
        unit: "users",
        method: "GET",
        path: "/users",
        confidence: "high",
      },
    ];
    expect(
      gradeHelperCase(plainSpec, "typescript", recorded, extracted).verdict,
    ).toBe("right");
  });

  it("marks an extra high-confidence request as wrong even when recorded ones are present", () => {
    const extracted: ExtractedCall[] = [
      {
        unit: "orders",
        method: "GET",
        path: "/orders",
        confidence: "high",
      },
      {
        unit: "users",
        method: "GET",
        path: "/users",
        confidence: "high",
      },
      {
        unit: "orders",
        method: "GET",
        path: "/ghost",
        confidence: "high",
      },
    ];
    const result = gradeHelperCase(
      plainSpec,
      "typescript",
      recorded,
      extracted,
    );
    expect(result.verdict).toBe("wrong");
    expect(result.detail).toContain("/ghost");
  });

  it("marks attribution of a concrete path on the helper itself as wrong", () => {
    const extracted: ExtractedCall[] = [
      {
        unit: "load",
        method: "GET",
        path: "/orders",
        confidence: "high",
      },
      {
        unit: "orders",
        method: "GET",
        path: "/orders",
        confidence: "high",
      },
      {
        unit: "users",
        method: "GET",
        path: "/users",
        confidence: "high",
      },
    ];
    const result = gradeHelperCase(
      plainSpec,
      "typescript",
      recorded,
      extracted,
    );
    expect(result.verdict).toBe("wrong");
    expect(result.detail).toContain("on load");
  });

  it("marks missing caller requests as missing", () => {
    const onlyHelper: ExtractedCall[] = [
      {
        unit: "load",
        method: "GET",
        path: null,
        confidence: "high",
      },
    ];
    expect(
      gradeHelperCase(plainSpec, "python", recorded, onlyHelper).verdict,
    ).toBe("missing");
  });

  it("marks low-confidence caller requests with the recorded path or an unread path as in doubt", () => {
    const lowRightPath: ExtractedCall[] = [
      {
        unit: "orders",
        method: "GET",
        path: "/orders",
        confidence: "low",
      },
      {
        unit: "users",
        method: "GET",
        path: "/users",
        confidence: "high",
      },
    ];
    const rightPathResult = gradeHelperCase(
      plainSpec,
      "typescript",
      recorded,
      lowRightPath,
    );
    expect(rightPathResult.verdict).toBe("in doubt");
    expect(rightPathResult.detail).toBe("orders GET /orders is low confidence");

    const unreadPath: ExtractedCall[] = [
      {
        unit: "orders",
        method: "GET",
        path: null,
        confidence: "low",
      },
      {
        unit: "users",
        method: "GET",
        path: "/users",
        confidence: "high",
      },
    ];
    const unreadResult = gradeHelperCase(
      plainSpec,
      "typescript",
      recorded,
      unreadPath,
    );
    expect(unreadResult.verdict).toBe("in doubt");
    expect(unreadResult.detail).toBe("orders GET /orders is unread");
  });

  it("marks a low-confidence caller request with an unrecorded full path as wrong", () => {
    const lowWrongPath: ExtractedCall[] = [
      {
        unit: "orders",
        method: "GET",
        path: "/wrong",
        confidence: "low",
      },
      {
        unit: "users",
        method: "GET",
        path: "/users",
        confidence: "high",
      },
    ];
    const result = gradeHelperCase(
      plainSpec,
      "typescript",
      recorded,
      lowWrongPath,
    );
    expect(result.verdict).toBe("wrong");
    expect(result.detail).toContain("extra GET /wrong on orders");
  });

  it("checks unknown-arg caller separately from its literal neighbor", () => {
    const unknownSpec: HelperCaseSpec = {
      name: "unknown-arg",
      description: "test",
      helpers: ["load"],
      invocations: [
        { caller: "orders" },
        { caller: "dynamicItem", args: ["/runtime"], unknown: true },
      ],
    };
    const unknownRecorded: readonly RecordedRequest[] = [
      { caller: "orders", method: "GET", path: "/orders" },
      { caller: "dynamicItem", method: "GET", path: "/runtime", unknown: true },
    ];
    const good: ExtractedCall[] = [
      {
        unit: "orders",
        method: "GET",
        path: "/orders",
        confidence: "high",
      },
      {
        unit: "dynamicItem",
        method: "GET",
        path: null,
        confidence: "low",
      },
    ];
    expect(
      gradeHelperCase(unknownSpec, "typescript", unknownRecorded, good).verdict,
    ).toBe("right");

    const leakedLow: ExtractedCall[] = [
      {
        unit: "orders",
        method: "GET",
        path: "/orders",
        confidence: "high",
      },
      {
        unit: "dynamicItem",
        method: "GET",
        path: "/orders",
        confidence: "low",
      },
    ];
    expect(
      gradeHelperCase(unknownSpec, "typescript", unknownRecorded, leakedLow)
        .verdict,
    ).toBe("wrong");
  });
});

describe("client-helpers conformance", () => {
  const recorded = readRecordedFile();
  const bugs = readHelperBugs();
  const bugMap = new Map(
    bugs.map((entry) => [`${entry.case}/${entry.language}`, entry]),
  );

  it("lists only valid case/language pairs in client-helpers/bugs.json", () => {
    const valid = new Set(
      HELPER_CASES.flatMap((spec) =>
        HELPER_LANGUAGES.map((lang) => `${spec.name}/${lang}`),
      ),
    );
    for (const entry of bugs) {
      expect(
        valid.has(`${entry.case}/${entry.language}`),
        `unknown bugs.json entry: ${entry.case}/${entry.language}`,
      ).toBe(true);
    }
  });

  for (const spec of HELPER_CASES) {
    for (const language of HELPER_LANGUAGES) {
      const id = `${spec.name}/${language}`;
      const known = bugMap.get(id);

      it(id, () => {
        const expected = recorded[spec.name]?.[language];
        expect(
          expected,
          `Missing recorded requests for ${id} in client-helpers/recorded.json`,
        ).toBeDefined();

        const root = path.join(os.tmpdir(), "suss-conformance-helpers");
        const out = runDirectory(root, `${spec.name}-${language}`);
        try {
          const summaries = extractCopy(
            caseDir(spec.name, language),
            HELPER_RUNNERS[language],
            out,
          );
          const extracted = extractClientCalls(summaries);
          const askResults = new Map<string, AskJson>();
          const concrete = (expected ?? []).filter(
            (req) => req.unknown !== true,
          );
          const questions = new Set(
            concrete.map((req) => `what calls ${req.method} ${req.path}`),
          );
          for (const question of questions) {
            askResults.set(question, askQuestion(question, out));
          }

          const result = gradeHelperCase(
            spec,
            language,
            expected ?? [],
            extracted,
            askResults,
          );

          if (known !== undefined) {
            expect(
              result.verdict,
              `${id} is listed in bugs.json as "${known.verdict}" (${known.detail}), got "${result.verdict}" (${result.detail}). If fixed, remove it from client-helpers/bugs.json.`,
            ).toBe(known.verdict);
            expect(
              result.detail,
              `${id} changed detail in bugs.json: expected "${known.detail}", got "${result.detail}". Update client-helpers/bugs.json if this change is expected.`,
            ).toBe(known.detail);
            return;
          }

          expect(
            result.verdict,
            `${id} failed: ${result.verdict} (${result.detail})`,
          ).toBe("right");
        } finally {
          removeRunDirectory(out);
        }
      });
    }
  }
});
