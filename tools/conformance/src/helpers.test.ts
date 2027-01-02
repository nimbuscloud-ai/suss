/**
 * Conformance tests for a project's own helpers across boundary kinds
 * (`http`, `env`, `queue`, `table`, `graphql`, `bucket`, `topic`, and `response`).
 *
 * Extracts each plain source program with `suss`, grades extracted
 * observations and `suss ask` answers against runtime-recorded
 * `helpers/<kind>/recorded.json`, and enforces `helpers/<kind>/bugs.json`
 * (failing on any unlisted miss/wrong result, changed detail, or listed bug
 * that has become `right`).
 */

import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  askQuestionsNeeded,
  callerListQuestion,
  caseDir,
  extractHelperAccesses,
  extractResponseOutcomes,
  gradeCallerList,
  gradeHelperCase,
  gradeResponseCase,
  HELPER_CASES_BY_KIND,
  HELPER_KINDS,
  HELPER_LANGUAGES,
  HELPER_LANGUAGES_BY_KIND,
  helperRunnerFor,
  normalizeRecorded,
  normalizeUnitName,
  RESPONSE_HELPER_CASES,
  readHelperBugs,
  readRecordedFile,
  readResponseBugs,
  readResponseRecordedFile,
  responseCaseDir,
  responseRunnerFor,
} from "./helpers.js";
import {
  askQuestionAsync,
  extractCopyAsync,
  removeRunDirectory,
  runDirectory,
} from "./suss.js";

import type {
  ExpectedAccess,
  ExtractedAccess,
  GradeResult,
  HelperCaseSpec,
} from "./helpers.js";
import type { AskJson } from "./suss.js";

describe("gradeHelperCase", () => {
  const plainHttpSpec: HelperCaseSpec = {
    name: "plain-param",
    description: "test",
    helpers: ["load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  };
  const recordedHttp: readonly ExpectedAccess[] = [
    { caller: "orders", verb: "GET", target: "/orders" },
    { caller: "users", verb: "GET", target: "/users" },
  ];

  const plainEnvSpec: HelperCaseSpec = {
    name: "plain-param",
    description: "test",
    helpers: ["setting"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  };
  const recordedEnv: readonly ExpectedAccess[] = [
    { caller: "region", verb: null, target: "REGION" },
    { caller: "bucket", verb: null, target: "BUCKET" },
  ];

  it("marks high-confidence caller matches with allowed unread helper as right", () => {
    const extracted: ExtractedAccess[] = [
      { unit: "load", verb: "GET", target: null, confidence: "high" },
      { unit: "orders", verb: "GET", target: "/orders", confidence: "high" },
      { unit: "users", verb: "GET", target: "/users", confidence: "high" },
    ];
    expect(
      gradeHelperCase(
        "http",
        plainHttpSpec,
        "typescript",
        recordedHttp,
        extracted,
      ).verdict,
    ).toBe("right");

    const envExtracted: ExtractedAccess[] = [
      { unit: "setting", verb: null, target: null, confidence: "high" },
      { unit: "region", verb: null, target: "REGION", confidence: "high" },
      { unit: "bucket", verb: null, target: "BUCKET", confidence: "high" },
    ];
    expect(
      gradeHelperCase("env", plainEnvSpec, "python", recordedEnv, envExtracted)
        .verdict,
    ).toBe("right");
  });

  it("marks an extra high-confidence access as wrong even when recorded ones are present", () => {
    const extracted: ExtractedAccess[] = [
      { unit: "orders", verb: "GET", target: "/orders", confidence: "high" },
      { unit: "users", verb: "GET", target: "/users", confidence: "high" },
      { unit: "orders", verb: "GET", target: "/ghost", confidence: "high" },
    ];
    const result = gradeHelperCase(
      "http",
      plainHttpSpec,
      "typescript",
      recordedHttp,
      extracted,
    );
    expect(result.verdict).toBe("wrong");
    expect(result.detail).toContain("/ghost");
  });

  it("marks attribution of a concrete target on the helper itself as wrong", () => {
    const extracted: ExtractedAccess[] = [
      { unit: "load", verb: "GET", target: "/orders", confidence: "high" },
      { unit: "orders", verb: "GET", target: "/orders", confidence: "high" },
      { unit: "users", verb: "GET", target: "/users", confidence: "high" },
    ];
    const result = gradeHelperCase(
      "http",
      plainHttpSpec,
      "typescript",
      recordedHttp,
      extracted,
    );
    expect(result.verdict).toBe("wrong");
    expect(result.detail).toContain("on load");

    const envHelperWrong: ExtractedAccess[] = [
      { unit: "setting", verb: null, target: "REGION", confidence: "high" },
      { unit: "region", verb: null, target: "REGION", confidence: "high" },
      { unit: "bucket", verb: null, target: "BUCKET", confidence: "high" },
    ];
    const envResult = gradeHelperCase(
      "env",
      plainEnvSpec,
      "ruby",
      recordedEnv,
      envHelperWrong,
    );
    expect(envResult.verdict).toBe("wrong");
    expect(envResult.detail).toBe("extra REGION on setting");
  });

  it("marks missing caller accesses as missing", () => {
    const onlyHelper: ExtractedAccess[] = [
      { unit: "load", verb: "GET", target: null, confidence: "high" },
    ];
    expect(
      gradeHelperCase("http", plainHttpSpec, "python", recordedHttp, onlyHelper)
        .verdict,
    ).toBe("missing");
  });

  it("marks low-confidence caller accesses with the recorded target or an unread target as in doubt", () => {
    const lowRightPath: ExtractedAccess[] = [
      { unit: "orders", verb: "GET", target: "/orders", confidence: "low" },
      { unit: "users", verb: "GET", target: "/users", confidence: "high" },
    ];
    const rightPathResult = gradeHelperCase(
      "http",
      plainHttpSpec,
      "typescript",
      recordedHttp,
      lowRightPath,
    );
    expect(rightPathResult.verdict).toBe("in doubt");
    expect(rightPathResult.detail).toBe("orders GET /orders is low confidence");

    const unreadPath: ExtractedAccess[] = [
      { unit: "orders", verb: "GET", target: null, confidence: "low" },
      { unit: "users", verb: "GET", target: "/users", confidence: "high" },
    ];
    const unreadResult = gradeHelperCase(
      "http",
      plainHttpSpec,
      "typescript",
      recordedHttp,
      unreadPath,
    );
    expect(unreadResult.verdict).toBe("in doubt");
    expect(unreadResult.detail).toBe("orders GET /orders is unread");

    const unreadEnv: ExtractedAccess[] = [
      { unit: "region", verb: null, target: null, confidence: "high" },
      { unit: "bucket", verb: null, target: "BUCKET", confidence: "high" },
    ];
    const unreadEnvResult = gradeHelperCase(
      "env",
      plainEnvSpec,
      "typescript",
      recordedEnv,
      unreadEnv,
    );
    expect(unreadEnvResult.verdict).toBe("in doubt");
    expect(unreadEnvResult.detail).toBe("region REGION is unread");
  });

  it("marks a low-confidence caller access with an unrecorded full target as wrong", () => {
    const lowWrongPath: ExtractedAccess[] = [
      { unit: "orders", verb: "GET", target: "/wrong", confidence: "low" },
      { unit: "users", verb: "GET", target: "/users", confidence: "high" },
    ];
    const result = gradeHelperCase(
      "http",
      plainHttpSpec,
      "typescript",
      recordedHttp,
      lowWrongPath,
    );
    expect(result.verdict).toBe("wrong");
    expect(result.detail).toContain("extra GET /wrong on orders");

    const lowWrongEnv: ExtractedAccess[] = [
      { unit: "region", verb: null, target: "WRONG_VAR", confidence: "low" },
      { unit: "bucket", verb: null, target: "BUCKET", confidence: "high" },
    ];
    const envResult = gradeHelperCase(
      "env",
      plainEnvSpec,
      "typescript",
      recordedEnv,
      lowWrongEnv,
    );
    expect(envResult.verdict).toBe("wrong");
    expect(envResult.detail).toBe("extra WRONG_VAR on region");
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
    const unknownRecorded: readonly ExpectedAccess[] = [
      { caller: "orders", verb: "GET", target: "/orders" },
      { caller: "dynamicItem", verb: "GET", target: "/runtime", unknown: true },
    ];
    const good: ExtractedAccess[] = [
      { unit: "orders", verb: "GET", target: "/orders", confidence: "high" },
      { unit: "dynamicItem", verb: "GET", target: null, confidence: "low" },
    ];
    expect(
      gradeHelperCase("http", unknownSpec, "typescript", unknownRecorded, good)
        .verdict,
    ).toBe("right");

    const leakedLow: ExtractedAccess[] = [
      { unit: "orders", verb: "GET", target: "/orders", confidence: "high" },
      {
        unit: "dynamicItem",
        verb: "GET",
        target: "/orders",
        confidence: "low",
      },
    ];
    expect(
      gradeHelperCase(
        "http",
        unknownSpec,
        "typescript",
        unknownRecorded,
        leakedLow,
      ).verdict,
    ).toBe("wrong");
  });

  it("grades a mixed concrete and unknown caller as right only on low confidence with a reason and an unread target beside it", () => {
    const mixedSpec: HelperCaseSpec = {
      name: "one-write-unread",
      description: "test",
      helpers: [],
      invocations: [
        { caller: "orders" },
        { caller: "orders", args: ["/runtime"], unknown: true },
      ],
    };
    const mixedRecorded: readonly ExpectedAccess[] = [
      { caller: "orders", verb: "GET", target: "/orders" },
      { caller: "orders", verb: "GET", target: "/runtime", unknown: true },
    ];

    expect(
      gradeHelperCase("http", mixedSpec, "typescript", mixedRecorded, [
        {
          unit: "orders",
          verb: "GET",
          target: "/orders",
          confidence: "low",
          hasReason: true,
        },
        {
          unit: "orders",
          verb: "GET",
          target: "{path}",
          confidence: "low",
          hasReason: true,
        },
      ]).verdict,
    ).toBe("right");

    const highConf = gradeHelperCase(
      "http",
      mixedSpec,
      "typescript",
      mixedRecorded,
      [
        {
          unit: "orders",
          verb: "GET",
          target: "/orders",
          confidence: "high",
          hasReason: false,
        },
      ],
    );
    expect(highConf.verdict).toBe("wrong");
    expect(highConf.detail).toBe(
      "orders GET /orders is high confidence despite unread write",
    );

    const noReason = gradeHelperCase(
      "http",
      mixedSpec,
      "typescript",
      mixedRecorded,
      [
        {
          unit: "orders",
          verb: "GET",
          target: "/orders",
          confidence: "low",
          hasReason: false,
        },
        {
          unit: "orders",
          verb: "GET",
          target: "{path}",
          confidence: "low",
          hasReason: false,
        },
      ],
    );
    expect(noReason.verdict).toBe("in doubt");
    expect(noReason.detail).toBe(
      "orders GET /orders is low confidence without a reason",
    );

    const missingUnread = gradeHelperCase(
      "http",
      mixedSpec,
      "typescript",
      mixedRecorded,
      [
        {
          unit: "orders",
          verb: "GET",
          target: "/orders",
          confidence: "low",
          hasReason: true,
        },
      ],
    );
    expect(missingUnread.verdict).toBe("missing");
    expect(missingUnread.detail).toBe("orders unread target missing");

    const onlyUnread = gradeHelperCase(
      "http",
      mixedSpec,
      "typescript",
      mixedRecorded,
      [
        {
          unit: "orders",
          verb: "GET",
          target: "{path}",
          confidence: "low",
          hasReason: false,
        },
      ],
    );
    expect(onlyUnread.verdict).toBe("in doubt");
    expect(onlyUnread.detail).toBe("orders GET /orders is unread");
  });

  it("marks a spurious unread access alongside all concrete accesses on a concrete caller as in doubt", () => {
    const emptyStartSpec: HelperCaseSpec = {
      name: "address-starts-empty",
      description: "test",
      helpers: [],
      invocations: [{ caller: "orders", args: [true] }],
    };
    const expected: readonly ExpectedAccess[] = [
      { caller: "orders", verb: "GET", target: "/orders" },
    ];
    const extraUnread = gradeHelperCase(
      "http",
      emptyStartSpec,
      "typescript",
      expected,
      [
        { unit: "orders", verb: "GET", target: "/orders", confidence: "high" },
        { unit: "orders", verb: "GET", target: null, confidence: "high" },
      ],
    );
    expect(extraUnread.verdict).toBe("in doubt");
    expect(extraUnread.detail).toBe("orders has extra unread access");
  });

  it("grades mayBeUnread callers as right on value or unread, silent when absent, and wrong on another caller's value", () => {
    const unreadCallerSpec: HelperCaseSpec = {
      name: "dict-dispatch",
      description: "test",
      helpers: ["load"],
      invocations: [
        { caller: "orders", mayBeUnread: true },
        { caller: "users" },
      ],
    };
    const expected: readonly ExpectedAccess[] = [
      { caller: "orders", verb: "GET", target: "/orders", mayBeUnread: true },
      { caller: "users", verb: "GET", target: "/users" },
    ];

    expect(
      gradeHelperCase("http", unreadCallerSpec, "typescript", expected, [
        { unit: "orders", verb: "GET", target: "/orders", confidence: "high" },
        { unit: "users", verb: "GET", target: "/users", confidence: "high" },
      ]).verdict,
    ).toBe("right");

    expect(
      gradeHelperCase("http", unreadCallerSpec, "typescript", expected, [
        { unit: "orders", verb: "GET", target: null, confidence: "low" },
        { unit: "users", verb: "GET", target: "/users", confidence: "high" },
      ]).verdict,
    ).toBe("right");

    const silentResult = gradeHelperCase(
      "http",
      unreadCallerSpec,
      "typescript",
      expected,
      [{ unit: "users", verb: "GET", target: "/users", confidence: "high" }],
    );
    expect(silentResult.verdict).toBe("silent");
    expect(silentResult.detail).toBe("orders GET /orders silent");

    const wrongResult = gradeHelperCase(
      "http",
      unreadCallerSpec,
      "typescript",
      expected,
      [
        { unit: "orders", verb: "GET", target: "/users", confidence: "high" },
        { unit: "users", verb: "GET", target: "/users", confidence: "high" },
      ],
    );
    expect(wrongResult.verdict).toBe("wrong");
    expect(wrongResult.detail).toBe("extra GET /users on orders");
  });

  it("grades queue payload keys and env-prefix partial suffixes", () => {
    const bodySpec: HelperCaseSpec = {
      name: "body-param",
      description: "test",
      helpers: ["publish"],
      invocations: [{ caller: "enqueueOrder", recordPayload: true }],
    };
    const bodyExpected: readonly ExpectedAccess[] = [
      {
        caller: "enqueueOrder",
        verb: null,
        target: "orders",
        payload: ["orderId", "total"],
      },
    ];
    expect(
      gradeHelperCase("queue", bodySpec, "typescript", bodyExpected, [
        {
          unit: "enqueueOrder",
          verb: null,
          target: "orders",
          payload: ["orderId", "total"],
          confidence: "high",
        },
      ]).verdict,
    ).toBe("right");

    const unreadPayload = gradeHelperCase(
      "queue",
      bodySpec,
      "typescript",
      bodyExpected,
      [
        {
          unit: "enqueueOrder",
          verb: null,
          target: "orders",
          confidence: "high",
        },
      ],
    );
    expect(unreadPayload.verdict).toBe("in doubt");
    expect(unreadPayload.detail).toBe("enqueueOrder orders payload unread");

    const envPrefixSpec: HelperCaseSpec = {
      name: "env-prefix",
      description: "test",
      helpers: ["publish"],
      invocations: [{ caller: "orders", partialSuffix: "-orders" }],
    };
    const envPrefixExpected: readonly ExpectedAccess[] = [
      {
        caller: "orders",
        verb: null,
        target: "prod-orders",
        partialSuffix: "-orders",
      },
    ];
    expect(
      gradeHelperCase("queue", envPrefixSpec, "typescript", envPrefixExpected, [
        {
          unit: "orders",
          verb: null,
          target: "{stage}-orders",
          confidence: "high",
        },
      ]).verdict,
    ).toBe("right");

    expect(
      gradeHelperCase("queue", envPrefixSpec, "typescript", envPrefixExpected, [
        { unit: "orders", verb: null, target: null, confidence: "high" },
      ]).verdict,
    ).toBe("in doubt");

    expect(
      gradeHelperCase("queue", envPrefixSpec, "typescript", envPrefixExpected, [
        {
          unit: "orders",
          verb: null,
          target: "prod-orders",
          confidence: "high",
        },
      ]).verdict,
    ).toBe("wrong");

    expect(
      gradeHelperCase("queue", envPrefixSpec, "typescript", envPrefixExpected, [
        {
          unit: "orders",
          verb: null,
          target: "{stage}-users",
          confidence: "high",
        },
      ]).verdict,
    ).toBe("wrong");
  });

  it("grades table verb, filter keys, and env-prefix partial suffixes", () => {
    const filterSpec: HelperCaseSpec = {
      name: "filter-param",
      description: "test",
      helpers: ["find"],
      invocations: [{ caller: "findOrder", recordFilters: true }],
    };
    const filterExpected: readonly ExpectedAccess[] = [
      {
        caller: "findOrder",
        verb: "read",
        target: "orders",
        filters: ["order_id"],
      },
    ];
    expect(
      gradeHelperCase("table", filterSpec, "typescript", filterExpected, [
        {
          unit: "findOrder",
          verb: "read",
          target: "orders",
          filters: ["order_id"],
          confidence: "high",
        },
      ]).verdict,
    ).toBe("right");

    const missingFilter = gradeHelperCase(
      "table",
      filterSpec,
      "typescript",
      filterExpected,
      [
        {
          unit: "findOrder",
          verb: "read",
          target: "orders",
          confidence: "high",
        },
      ],
    );
    expect(missingFilter.verdict).toBe("in doubt");
    expect(missingFilter.detail).toBe("findOrder read orders filters unread");

    const wrongVerb = gradeHelperCase(
      "table",
      filterSpec,
      "typescript",
      filterExpected,
      [
        {
          unit: "findOrder",
          verb: "write",
          target: "orders",
          filters: ["order_id"],
          confidence: "high",
        },
      ],
    );
    expect(wrongVerb.verdict).toBe("wrong");
    expect(wrongVerb.detail).toBe("extra write orders on findOrder");
  });

  it("asks only the concrete questions that have a matching extracted access", () => {
    expect(
      askQuestionsNeeded(
        "http",
        recordedHttp,
        [
          {
            unit: "orders",
            verb: "GET",
            target: "/orders",
            confidence: "high",
          },
        ],
        "typescript",
      ),
    ).toEqual(["what calls GET /orders"]);
    expect(askQuestionsNeeded("http", recordedHttp, [], "typescript")).toEqual(
      [],
    );
  });

  it("strips route suffixes from unit names and grades HTTP body fields", () => {
    expect(normalizeUnitName("main.ts::loadItem#GET /orders")).toBe("loadItem");
    expect(normalizeUnitName("main.rb::load_item#POST /admin/orders")).toBe(
      "loadItem",
    );
    expect(normalizeUnitName("Client#create_order")).toBe("createOrder");
    expect(normalizeUnitName("config.LoadSetting")).toBe("loadSetting");
    expect(normalizeUnitName("[]")).toBe("[]");

    const fieldsSpec: HelperCaseSpec = {
      name: "response-interceptor",
      description: "test",
      helpers: ["unwrap"],
      invocations: [{ caller: "orders", recordFields: true }],
    };
    const expected: readonly ExpectedAccess[] = [
      {
        caller: "orders",
        verb: "GET",
        target: "/orders",
        fields: ["orderId", "total"],
      },
    ];
    expect(
      gradeHelperCase("http", fieldsSpec, "typescript", expected, [
        {
          unit: "orders",
          verb: "GET",
          target: "/orders",
          fields: ["orderId", "total"],
          confidence: "high",
        },
      ]).verdict,
    ).toBe("right");

    const missingFields = gradeHelperCase(
      "http",
      fieldsSpec,
      "typescript",
      expected,
      [
        {
          unit: "orders",
          verb: "GET",
          target: "/orders",
          fields: [],
          confidence: "high",
        },
      ],
    );
    expect(missingFields.verdict).toBe("missing");
    expect(missingFields.detail).toBe("orders GET /orders fields missing");

    const unreadFields = gradeHelperCase(
      "http",
      fieldsSpec,
      "typescript",
      expected,
      [
        {
          unit: "orders",
          verb: "GET",
          target: "/orders",
          confidence: "high",
        },
      ],
    );
    expect(unreadFields.verdict).toBe("in doubt");
    expect(unreadFields.detail).toBe("orders GET /orders fields unread");

    const wrongFields = gradeHelperCase(
      "http",
      fieldsSpec,
      "typescript",
      expected,
      [
        {
          unit: "orders",
          verb: "GET",
          target: "/orders",
          fields: ["data", "status"],
          confidence: "low",
        },
      ],
    );
    expect(wrongFields.verdict).toBe("wrong");
    expect(wrongFields.detail).toBe(
      "extra fields [data, status] on orders GET /orders",
    );
  });

  it("grades GraphQL operation type, name, selected fields, and variables", () => {
    const gqlSpec: HelperCaseSpec = {
      name: "variables-param",
      description: "test",
      helpers: ["runQuery"],
      invocations: [{ caller: "orders", recordVariables: true }],
    };
    const expected: readonly ExpectedAccess[] = [
      {
        caller: "orders",
        verb: "query",
        target: "GetOrder",
        fields: ["order.id", "order.total"],
        variables: ["id"],
      },
    ];
    expect(
      gradeHelperCase("graphql", gqlSpec, "typescript", expected, [
        {
          unit: "orders",
          verb: "query",
          target: "GetOrder",
          fields: ["order.id", "order.total"],
          variables: ["id"],
          confidence: "high",
        },
      ]).verdict,
    ).toBe("right");

    const missingFields = gradeHelperCase(
      "graphql",
      gqlSpec,
      "typescript",
      expected,
      [
        {
          unit: "orders",
          verb: "query",
          target: "GetOrder",
          fields: ["order.id"],
          variables: ["id"],
          confidence: "high",
        },
      ],
    );
    expect(missingFields.verdict).toBe("missing");
    expect(missingFields.detail).toBe("orders query GetOrder fields missing");

    const extraField = gradeHelperCase(
      "graphql",
      gqlSpec,
      "typescript",
      expected,
      [
        {
          unit: "orders",
          verb: "query",
          target: "GetOrder",
          fields: ["order.id", "order.total", "user.email"],
          variables: ["id"],
          confidence: "high",
        },
      ],
    );
    expect(extraField.verdict).toBe("wrong");
    expect(extraField.detail).toBe(
      "extra fields [user.email] on orders query GetOrder",
    );
  });

  it("grades S3 bucket accesses, key prefixes, and ask questions", () => {
    const bucketSpec: HelperCaseSpec = {
      name: "key-prefix-param",
      description: "test",
      helpers: ["listPrefix"],
      invocations: [{ caller: "listOrders", recordFilters: true }],
    };
    const expected: readonly ExpectedAccess[] = [
      {
        caller: "listOrders",
        verb: "read",
        target: "archive-bucket",
        filters: ["orders/"],
      },
    ];
    const extracted: ExtractedAccess[] = [
      {
        unit: "listOrders",
        verb: "read",
        target: "archive-bucket",
        filters: ["orders/"],
        confidence: "high",
      },
    ];
    expect(
      askQuestionsNeeded("bucket", expected, extracted, "typescript"),
    ).toEqual(["what reads s3:archive-bucket"]);
    const askResults = new Map<string, AskJson>([
      [
        "what reads s3:archive-bucket",
        {
          question: "what reads s3:archive-bucket",
          found: true,
          items: [{ unit: "main.ts::listOrders" }],
          caveats: [],
        },
      ],
    ]);
    expect(
      gradeHelperCase(
        "bucket",
        bucketSpec,
        "typescript",
        expected,
        extracted,
        askResults,
      ).verdict,
    ).toBe("right");

    const missingPrefix = gradeHelperCase(
      "bucket",
      bucketSpec,
      "typescript",
      expected,
      [
        {
          unit: "listOrders",
          verb: "read",
          target: "archive-bucket",
          filters: ["{prefix}"],
          confidence: "high",
        },
      ],
      askResults,
    );
    expect(missingPrefix.verdict).toBe("in doubt");
    expect(missingPrefix.detail).toBe(
      "listOrders read archive-bucket filters unread",
    );

    const wrongPrefix = gradeHelperCase(
      "bucket",
      bucketSpec,
      "typescript",
      expected,
      [
        {
          unit: "listOrders",
          verb: "read",
          target: "archive-bucket",
          filters: ["users/"],
          confidence: "high",
        },
      ],
      askResults,
    );
    expect(wrongPrefix.verdict).toBe("wrong");
    expect(wrongPrefix.detail).toBe(
      "extra filters [users/] on listOrders read archive-bucket",
    );
  });

  it("grades SNS topic publishes, payload keys, and ask questions", () => {
    const topicSpec: HelperCaseSpec = {
      name: "body-param",
      description: "test",
      helpers: ["publish"],
      invocations: [{ caller: "publishOrder", recordPayload: true }],
    };
    const expected: readonly ExpectedAccess[] = [
      {
        caller: "publishOrder",
        verb: null,
        target: "orders",
        payload: ["orderId", "total"],
      },
    ];
    const extracted: ExtractedAccess[] = [
      {
        unit: "publishOrder",
        verb: null,
        target: "orders",
        payload: ["orderId", "total"],
        confidence: "high",
      },
    ];
    expect(
      askQuestionsNeeded("topic", expected, extracted, "typescript"),
    ).toEqual([
      "what writes bus:aws.sns arn:aws:sns:us-east-1:000000000000:orders",
    ]);
    const askResults = new Map<string, AskJson>([
      [
        "what writes bus:aws.sns arn:aws:sns:us-east-1:000000000000:orders",
        {
          question:
            "what writes bus:aws.sns arn:aws:sns:us-east-1:000000000000:orders",
          found: true,
          items: [{ unit: "main.ts::publishOrder" }],
          caveats: [],
        },
      ],
    ]);
    expect(
      gradeHelperCase(
        "topic",
        topicSpec,
        "typescript",
        expected,
        extracted,
        askResults,
      ).verdict,
    ).toBe("right");
  });
});

describe("gradeCallerList", () => {
  const spec: HelperCaseSpec = {
    name: "dict-caller",
    description: "test",
    helpers: ["loadRow"],
    otherCallers: true,
    invocations: [{ caller: "orders" }, { caller: "users" }],
  };
  const expected: readonly ExpectedAccess[] = [
    { caller: "orders", verb: "read", target: "orders" },
    { caller: "users", verb: "read", target: "users" },
  ];
  const right: GradeResult = {
    kind: "table",
    caseName: "dict-caller",
    language: "python",
    verdict: "right",
    detail: "matched all recorded caller accesses",
  };
  const answer = (units: string[], caveats: string[] = []): AskJson => ({
    question: "what calls load_row",
    found: true,
    items: units.map((unit) => ({ unit })),
    caveats,
  });

  it("asks by the name the helper has in each language", () => {
    expect(callerListQuestion(spec, "typescript")).toBe("what calls loadRow");
    expect(callerListQuestion(spec, "python")).toBe("what calls load_row");
    expect(callerListQuestion(spec, "ruby")).toBe("what calls load_row");
    expect(callerListQuestion(spec, "rust")).toBe("what calls load_row");
    expect(callerListQuestion(spec, "go")).toBe("what calls loadRow");
    expect(callerListQuestion({ ...spec, exportsHelper: true }, "go")).toBe(
      "what calls LoadRow",
    );
  });

  it("takes a list with every caller that ran, and a shorter one with a caveat", () => {
    const every = answer(["main.py::orders", "main.py::users"]);
    const caveat = answer(["main.py::orders"], ["there may be other callers"]);

    expect(gradeCallerList(right, spec, expected, every)).toBe(right);
    expect(gradeCallerList(right, spec, expected, caveat)).toBe(right);
  });

  it("is silent about a caller that's left out without a caveat", () => {
    expect(
      gradeCallerList(right, spec, expected, answer(["main.py::orders"])),
    ).toMatchObject({
      verdict: "silent",
      detail: 'ask "what calls load_row" leaves out users without a caveat',
    });
  });

  it("wants a caveat when other projects can call the helper", () => {
    const exported: readonly ExpectedAccess[] = [
      { caller: "orders", verb: "read", target: "orders" },
      { caller: "loadRow", verb: "read", target: "items", unknown: true },
    ];

    expect(
      gradeCallerList(right, spec, exported, answer(["main.py::orders"])),
    ).toMatchObject({
      verdict: "silent",
      detail:
        'ask "what calls load_row" leaves out other projects without a caveat',
    });
  });

  it("keeps a worse grade, and lists both mistakes", () => {
    const wrong: GradeResult = {
      ...right,
      verdict: "wrong",
      detail: "extra read orders on loadRow",
    };

    expect(
      gradeCallerList(wrong, spec, expected, answer(["main.py::orders"])),
    ).toMatchObject({
      verdict: "wrong",
      detail:
        'extra read orders on loadRow; ask "what calls load_row" leaves out users without a caveat',
    });
  });
});

for (const kind of HELPER_KINDS) {
  describe(`helpers/${kind} conformance`, () => {
    const cases = HELPER_CASES_BY_KIND[kind];
    const languages = HELPER_LANGUAGES_BY_KIND[kind];
    const recorded = readRecordedFile(kind);
    const bugs = readHelperBugs(kind);
    const bugMap = new Map(
      bugs.map((entry) => [`${entry.case}/${entry.language}`, entry]),
    );

    it(`lists only valid case/language pairs in helpers/${kind}/bugs.json`, () => {
      const valid = new Set(
        cases.flatMap((spec) =>
          languages.map((lang) => `${spec.name}/${lang}`),
        ),
      );
      for (const entry of bugs) {
        expect(
          valid.has(`${entry.case}/${entry.language}`),
          `unknown bugs.json entry in helpers/${kind}: ${entry.case}/${entry.language}`,
        ).toBe(true);
      }
    });

    for (const spec of cases) {
      for (const language of languages) {
        const id = `${spec.name}/${language}`;
        const known = bugMap.get(id);

        it.concurrent(id, async ({ expect: testExpect }) => {
          const raw = recorded[spec.name]?.[language];
          testExpect(
            raw,
            `Missing recorded entries for ${kind}/${id} in helpers/${kind}/recorded.json`,
          ).toBeDefined();
          const expected = normalizeRecorded(kind, raw ?? []);

          const root = path.join(
            os.tmpdir(),
            `suss-conformance-helpers-${kind}`,
          );
          const out = runDirectory(root, `${spec.name}-${language}`);
          try {
            const summaries = await extractCopyAsync(
              caseDir(kind, spec.name, language),
              helperRunnerFor(kind, language),
              out,
            );
            const extracted = extractHelperAccesses(kind, summaries);
            const questions = askQuestionsNeeded(
              kind,
              expected,
              extracted,
              language,
            );
            const [askEntries, callerAnswer] = await Promise.all([
              Promise.all(
                questions.map(
                  async (question) =>
                    [question, await askQuestionAsync(question, out)] as const,
                ),
              ),
              spec.otherCallers === true
                ? askQuestionAsync(callerListQuestion(spec, language), out)
                : Promise.resolve(undefined),
            ]);
            const askResults = new Map<string, AskJson>(askEntries);

            const graded = gradeHelperCase(
              kind,
              spec,
              language,
              expected,
              extracted,
              askResults,
            );
            const result =
              callerAnswer !== undefined
                ? gradeCallerList(graded, spec, expected, callerAnswer)
                : graded;

            if (known !== undefined) {
              testExpect(
                result.verdict,
                `${kind}/${id} is listed in bugs.json as "${known.verdict}" (${known.detail}), got "${result.verdict}" (${result.detail}). If fixed, remove it from helpers/${kind}/bugs.json.`,
              ).toBe(known.verdict);
              testExpect(
                result.detail,
                `${kind}/${id} changed detail in bugs.json: expected "${known.detail}", got "${result.detail}". Update helpers/${kind}/bugs.json if this change is expected.`,
              ).toBe(known.detail);
              return;
            }

            testExpect(
              result.verdict,
              `${kind}/${id} failed: ${result.verdict} (${result.detail})`,
            ).toBe("right");
          } finally {
            removeRunDirectory(out);
          }
        });
      }
    }
  });
}

describe("gradeResponseCase", () => {
  const statusSpec = RESPONSE_HELPER_CASES[0];

  it("grades route statuses, unknown statuses, and response bodies", () => {
    expect(
      gradeResponseCase(
        statusSpec,
        "typescript",
        {
          routes: [
            { method: "GET", path: "/orders", statuses: [409] },
            { method: "GET", path: "/users", statuses: [422] },
          ],
        },
        {
          routes: [
            {
              method: "GET",
              path: "/orders",
              statuses: [409],
              body: {},
              hasUnreadBody: false,
            },
            {
              method: "GET",
              path: "/users",
              statuses: [422],
              body: {},
              hasUnreadBody: false,
            },
          ],
          jobs: [],
        },
      ).verdict,
    ).toBe("right");

    const fabricated = gradeResponseCase(
      statusSpec,
      "python",
      {
        routes: [
          {
            method: "GET",
            path: "/dynamic",
            statuses: [418],
            unknownStatus: true,
          },
        ],
      },
      {
        routes: [
          {
            method: "GET",
            path: "/dynamic",
            statuses: [409],
            body: {},
            hasUnreadBody: false,
          },
        ],
        jobs: [],
      },
    );
    expect(fabricated.verdict).toBe("wrong");
    expect(fabricated.detail).toBe("fabricated status 409 on GET /dynamic");

    const widenedBody = gradeResponseCase(
      statusSpec,
      "ruby",
      {
        routes: [
          {
            method: "GET",
            path: "/orders",
            statuses: [404],
            body: { kind: ['"order"'] },
          },
        ],
      },
      {
        routes: [
          {
            method: "GET",
            path: "/orders",
            statuses: [404],
            body: { kind: ["text"] },
            hasUnreadBody: false,
          },
        ],
        jobs: [],
      },
    );
    expect(widenedBody.verdict).toBe("in doubt");
    expect(widenedBody.detail).toBe("GET /orders body.kind is text");
  });

  it("grades job raises and return bodies", () => {
    const jobSpec = RESPONSE_HELPER_CASES.find(
      (entry) => entry.name === "job-return-helper",
    );
    expect(jobSpec).toBeDefined();
    if (jobSpec === undefined) {
      return;
    }
    const jobWrong = gradeResponseCase(
      jobSpec,
      "typescript",
      {
        jobs: [
          {
            job: "processOrders",
            ends: ["raises OrderConflictError", "returns"],
          },
        ],
      },
      {
        routes: [],
        jobs: [
          {
            job: "processOrders",
            ends: [
              "raises OrderConflictError",
              "raises UserMissingError",
              "returns",
            ],
            returnBody: {},
            hasUnreadReturn: false,
          },
        ],
      },
    );
    expect(jobWrong.verdict).toBe("wrong");
    expect(jobWrong.detail).toBe(
      "extra raises UserMissingError on processOrders",
    );

    const jobInDoubt = gradeResponseCase(
      jobSpec,
      "typescript",
      {
        jobs: [
          {
            job: "processOrders",
            ends: ["returns"],
            returnBody: { kind: ['"order"'], ok: ["true"] },
          },
        ],
      },
      {
        routes: [],
        jobs: [
          {
            job: "processOrders",
            ends: ["returns"],
            returnBody: { kind: ["text"], ok: ["true"] },
            hasUnreadReturn: false,
          },
        ],
      },
    );
    expect(jobInDoubt.verdict).toBe("in doubt");
    expect(jobInDoubt.detail).toBe("processOrders return.kind is text");
  });
});

describe("helpers/response conformance", () => {
  const recorded = readResponseRecordedFile();
  const bugs = readResponseBugs();
  const bugMap = new Map(
    bugs.map((entry) => [`${entry.case}/${entry.language}`, entry]),
  );

  it("lists only valid case/language pairs in helpers/response/bugs.json", () => {
    const valid = new Set(
      RESPONSE_HELPER_CASES.flatMap((spec) =>
        HELPER_LANGUAGES.map((lang) => `${spec.name}/${lang}`),
      ),
    );
    for (const entry of bugs) {
      expect(
        valid.has(`${entry.case}/${entry.language}`),
        `unknown bugs.json entry in helpers/response: ${entry.case}/${entry.language}`,
      ).toBe(true);
    }
  });

  for (const spec of RESPONSE_HELPER_CASES) {
    for (const language of HELPER_LANGUAGES) {
      const id = `${spec.name}/${language}`;
      const known = bugMap.get(id);

      it.concurrent(id, async ({ expect: testExpect }) => {
        const expected = recorded[spec.name]?.[language];
        testExpect(
          expected,
          `Missing recorded entries for response/${id} in helpers/response/recorded.json`,
        ).toBeDefined();
        const root = path.join(
          os.tmpdir(),
          "suss-conformance-helpers-response",
        );
        const out = runDirectory(root, `${spec.name}-${language}`);
        try {
          const summaries = await extractCopyAsync(
            responseCaseDir(spec.name, language),
            responseRunnerFor(spec.subject, language),
            out,
          );
          const extracted = extractResponseOutcomes(summaries);
          const result = gradeResponseCase(
            spec,
            language,
            expected ?? {},
            extracted,
          );

          if (known !== undefined) {
            testExpect(
              result.verdict,
              `response/${id} is listed in bugs.json as "${known.verdict}" (${known.detail}), got "${result.verdict}" (${result.detail}). If fixed, remove it from helpers/response/bugs.json.`,
            ).toBe(known.verdict);
            testExpect(
              result.detail,
              `response/${id} changed detail in bugs.json: expected "${known.detail}", got "${result.detail}". Update helpers/response/bugs.json if this change is expected.`,
            ).toBe(known.detail);
            return;
          }

          testExpect(
            result.verdict,
            `response/${id} failed: ${result.verdict} (${result.detail})`,
          ).toBe("right");
        } finally {
          removeRunDirectory(out);
        }
      });
    }
  }
});
