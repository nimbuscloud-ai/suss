// What the reader says about a table Terraform declares. The shapes
// here are the ones a module writes: a name built at deploy time, keys
// stated on the resource, and indexes as their own blocks.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  readMetricContractMetadata,
  readMetricReadingMetadata,
  readStorageContractMetadata,
} from "@suss/behavioral-ir";

import { terraformFileToSummaries, terraformToSummaries } from "./index.js";

import type { BehavioralSummary, StorageSemantics } from "@suss/behavioral-ir";
import type { TerraformPack } from "./pack.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * What a pack says about the two resources these tests use. The reader
 * has no AWS knowledge of its own, so every test states it here.
 */
const AWS: TerraformPack = {
  name: "test-aws",
  provider: "aws",
  resources: [
    {
      resource: "aws_dynamodb_table",
      providerVersions: ">=4 <7",
      boundary: {
        kind: "storage",
        storageSystem: "aws.dynamodb",
        transport: "aws-sdk",
        nameAttribute: "name",
        fieldSet: "partial",
        identifies: ["hash_key", "range_key"],
        accessPathBlocks: ["global_secondary_index", "local_secondary_index"],
        serves: {
          kindAttribute: "projection_type",
          fieldsAttribute: "non_key_attributes",
          everything: "ALL",
        },
        fieldTypes: {
          block: "attribute",
          nameAttribute: "name",
          typeAttribute: "type",
        },
      },
    },
    {
      resource: "aws_sqs_queue",
      providerVersions: ">=4 <7",
      boundary: {
        kind: "message-bus",
        messageBus: "aws_sqs",
        nameAttribute: "name",
      },
    },
  ],
};

const PACKS = { packs: [AWS] };

const ORDERS = `
resource "aws_dynamodb_table" "orders" {
  name         = "\${local.environment}-orders-v1"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "order_id"
  range_key    = "placed_at"

  attribute {
    name = "order_id"
    type = "S"
  }
  attribute {
    name = "placed_at"
    type = "N"
  }
  attribute {
    name = "customer_id"
    type = "S"
  }

  global_secondary_index {
    name            = "by-customer-v1"
    hash_key        = "customer_id"
    projection_type = "ALL"
  }
}
`;

function storageOf(
  summaries: BehavioralSummary[],
): Array<{ summary: BehavioralSummary; semantics: StorageSemantics }> {
  return summaries.flatMap((summary) => {
    const semantics = summary.identity.boundaryBinding?.semantics;
    return semantics?.name === "storage" ? [{ summary, semantics }] : [];
  });
}

describe("a table Terraform declares", () => {
  it("takes the resource label as the container and the deployed name as a pattern", () => {
    const [table] = storageOf(
      terraformToSummaries(ORDERS, "main.tf", PACKS),
    ).filter((s) => s.semantics.accessPath === null);

    expect(table.semantics).toMatchObject({
      storageSystem: "aws.dynamodb",
      container: "orders",
      accessPath: null,
    });
    expect(table.summary.identity.boundaryBinding?.transport).toBe("aws-sdk");
    expect(readStorageContractMetadata(table.summary)?.physicalTable).toBe(
      "{local.environment}-orders-v1",
    );
  });

  it("states the keys it identifies an item by, partition key first", () => {
    const [table] = storageOf(
      terraformToSummaries(ORDERS, "main.tf", PACKS),
    ).filter((s) => s.semantics.accessPath === null);

    const contract = readStorageContractMetadata(table.summary);
    expect(contract?.fieldSet).toBe("partial");
    expect(contract?.identifies).toEqual({
      kind: "keyFields",
      fields: ["order_id", "placed_at"],
    });
    expect(contract?.fields).toEqual([
      { name: "order_id", type: "S", primary: true },
      { name: "placed_at", type: "N", primary: true },
    ]);
  });

  it("gives a secondary index its own boundary, keyed on that index's fields", () => {
    const [index] = storageOf(
      terraformToSummaries(ORDERS, "main.tf", PACKS),
    ).filter((s) => s.semantics.accessPath !== null);

    expect(index.semantics).toMatchObject({
      container: "orders",
      accessPath: "by-customer-v1",
    });
    expect(readStorageContractMetadata(index.summary)?.identifies).toEqual({
      kind: "keyFields",
      fields: ["customer_id"],
    });
  });

  it("reads a local secondary index the same way as a global one", () => {
    const summaries = storageOf(
      terraformToSummaries(
        `
        resource "aws_dynamodb_table" "orders" {
          name     = "orders-v1"
          hash_key = "order_id"
          local_secondary_index {
            name      = "by-status"
            hash_key  = "order_id"
            range_key = "status"
          }
        }
        `,
        "main.tf",
        PACKS,
      ),
    );

    expect(summaries.map((s) => s.semantics.accessPath)).toEqual([
      null,
      "by-status",
    ]);
  });

  it("reads a name nothing fills in as itself", () => {
    const [table] = storageOf(
      terraformToSummaries(
        [
          'resource "aws_dynamodb_table" "sessions" {',
          '  name     = "sessions-v1"',
          '  hash_key = "sid"',
          "}",
        ].join("\n"),
        "main.tf",
        PACKS,
      ),
    );

    expect(readStorageContractMetadata(table.summary)?.physicalTable).toBe(
      "sessions-v1",
    );
  });

  it("leaves every other resource type alone", () => {
    expect(
      terraformToSummaries(
        `
        resource "aws_security_group" "web" {
          name = "web"
        }
        resource "aws_iam_role" "runner" {
          name = "runner"
        }
        `,
        "main.tf",
        PACKS,
      ),
    ).toEqual([]);
  });

  it("says nothing about a configuration it cannot parse", () => {
    expect(terraformToSummaries("resource {{{", "main.tf", PACKS)).toEqual([]);
  });

  it("reads every .tf file in a directory", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-tf-"));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, "main.tf"), ORDERS);
    fs.writeFileSync(
      path.join(dir, "sessions.tf"),
      [
        'resource "aws_dynamodb_table" "sessions" {',
        '  name     = "sessions-v1"',
        '  hash_key = "sid"',
        "}",
      ].join("\n"),
    );
    fs.writeFileSync(path.join(dir, "README.md"), "not terraform");

    expect(
      storageOf(terraformFileToSummaries(dir, PACKS))
        .map((s) => s.semantics.container)
        .sort(),
    ).toEqual(["orders", "orders", "sessions"]);
  });
});

describe("what a pack says, and which provider version it says it for", () => {
  const QUEUE = [
    'resource "aws_sqs_queue" "jobs" {',
    '  name = "${var.environment}-jobs"',
    "}",
  ].join("\n");

  function pinned(version: string): string {
    return [
      "terraform {",
      "  required_providers {",
      "    aws = {",
      '      source  = "hashicorp/aws"',
      `      version = "${version}"`,
      "    }",
      "  }",
      "}",
      QUEUE,
    ].join("\n");
  }

  it("reads a queue as a channel, with its deployed name as a pattern", () => {
    const [queue] = terraformToSummaries(QUEUE, "main.tf", PACKS);
    const semantics = queue.identity.boundaryBinding?.semantics;

    expect(semantics).toMatchObject({
      name: "message-bus",
      messageBus: "aws_sqs",
      channel: "jobs",
    });
    expect(
      (queue.metadata?.messageBus as { physicalName?: string })?.physicalName,
    ).toBe("{var.environment}-jobs");
  });

  it("reads a resource when the configuration pins a version the entry describes", () => {
    expect(
      terraformToSummaries(pinned("~> 5.0"), "main.tf", PACKS),
    ).toHaveLength(1);
  });

  it("says nothing about a resource whose provider version the entry does not describe", () => {
    expect(terraformToSummaries(pinned("~> 3.0"), "main.tf", PACKS)).toEqual(
      [],
    );
  });

  it("reads a configuration that pins nothing, since nothing said otherwise", () => {
    expect(terraformToSummaries(QUEUE, "main.tf", PACKS)).toHaveLength(1);
  });

  it("says nothing when no pack states the resource", () => {
    expect(
      terraformToSummaries(QUEUE, "main.tf", {
        packs: [{ name: "empty", provider: "aws", resources: [] }],
      }),
    ).toEqual([]);
  });
});

describe("an entry gated on what an attribute says", () => {
  const GATED: TerraformPack = {
    name: "test-cache",
    provider: "aws",
    resources: [
      {
        resource: "aws_elasticache_cluster",
        providerVersions: ">=4 <7",
        appliesWhen: {
          attribute: "engine",
          equals: ["redis"],
          whenUnset: "read",
        },
        boundary: {
          kind: "storage",
          storageSystem: "redis",
          declares: "store",
          fieldSet: "none",
        },
      },
      {
        resource: "aws_memorydb_cluster",
        providerVersions: ">=4 <7",
        appliesWhen: { attribute: "engine", equals: ["redis"] },
        boundary: { kind: "storage", storageSystem: "redis", fieldSet: "none" },
      },
    ],
  };

  function cluster(attributes: string, resource = "aws_elasticache_cluster") {
    return terraformToSummaries(
      `resource "${resource}" "sessions" {\n${attributes}\n}`,
      "main.tf",
      { packs: [GATED] },
    );
  }

  it("reads the resource when the attribute says what the entry describes", () => {
    expect(cluster('  engine = "redis"')).toHaveLength(1);
  });

  it("skips the resource when the attribute says something else", () => {
    expect(cluster('  engine = "memcached"')).toEqual([]);
  });

  it("skips a value built at deploy time, which settles nothing", () => {
    expect(cluster("  engine = var.engine")).toEqual([]);
  });

  it("skips a resource whose gate attribute is not text", () => {
    expect(cluster("  engine = 8")).toEqual([]);
  });

  it("reads an unset attribute only when the entry says to", () => {
    expect(cluster("")).toHaveLength(1);
    expect(cluster("", "aws_memorydb_cluster")).toEqual([]);
  });

  it("declares a store-level entry with no container name to pair on", () => {
    const [summary] = cluster('  engine = "redis"');
    expect(summary?.identity.boundaryBinding?.semantics).toMatchObject({
      name: "storage",
      container: null,
    });
    expect(
      (summary?.metadata?.storageContract as { physicalTable?: string })
        ?.physicalTable,
    ).toBeUndefined();
  });
});

describe("shapes a configuration writes that the reader has to take as they come", () => {
  it("marks a queue the provider is told to make FIFO", () => {
    const [queue] = terraformToSummaries(
      [
        'resource "aws_sqs_queue" "jobs" {',
        '  name       = "jobs.fifo"',
        "  fifo_queue = true",
        "}",
      ].join("\n"),
      "main.tf",
      PACKS,
    );

    expect(queue.metadata?.messageBus).toEqual({
      physicalName: "jobs.fifo",
      fifoQueue: true,
    });
  });

  it("does not record a deployed name when the resource states none", () => {
    const [queue] = terraformToSummaries(
      ['resource "aws_sqs_queue" "jobs" {', "  delay_seconds = 90", "}"].join(
        "\n",
      ),
      "main.tf",
      PACKS,
    );

    expect(queue.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "jobs",
    });
    expect(queue.metadata?.messageBus).toEqual({});
  });

  it("reads two resources of one type, which HCL writes as a list", () => {
    const summaries = terraformToSummaries(
      [
        'resource "aws_sqs_queue" "first" {',
        '  name = "first"',
        "}",
        'resource "aws_sqs_queue" "second" {',
        '  name = "second"',
        "}",
      ].join("\n"),
      "main.tf",
      PACKS,
    );

    expect(summaries.map((s) => s.identity.name)).toEqual([
      "aws_sqs_queue.first",
      "aws_sqs_queue.second",
    ]);
  });

  it("skips an index block without a name, since nothing addresses it", () => {
    const summaries = terraformToSummaries(
      [
        'resource "aws_dynamodb_table" "orders" {',
        '  name     = "orders"',
        '  hash_key = "order_id"',
        "  global_secondary_index {",
        '    hash_key = "customer_id"',
        "  }",
        "}",
      ].join("\n"),
      "main.tf",
      PACKS,
    );

    expect(summaries).toHaveLength(1);
  });

  it("leaves a resource alone when the pack that states it is for another provider", () => {
    const google = {
      name: "test-google",
      provider: "google",
      resources: [
        {
          resource: "aws_sqs_queue",
          providerVersions: ">=1",
          boundary: {
            kind: "message-bus" as const,
            messageBus: "aws_sqs" as const,
            nameAttribute: "name",
          },
        },
      ],
    };
    const source = [
      "terraform {",
      "  required_providers {",
      "    aws = {",
      '      version = "~> 5.0"',
      "    }",
      "  }",
      "}",
      'resource "aws_sqs_queue" "jobs" {',
      '  name = "jobs"',
      "}",
    ].join("\n");

    // The pin is on `aws`, and this pack speaks for `google`, so its
    // entry is read whatever the aws pin says.
    expect(
      terraformToSummaries(source, "main.tf", { packs: [google] }),
    ).toHaveLength(1);
  });

  it("reads an entry when the pin is text semver cannot settle", () => {
    const source = [
      "terraform {",
      "  required_providers {",
      "    aws = {",
      '      version = "whatever hashicorp ships"',
      "    }",
      "  }",
      "}",
      'resource "aws_sqs_queue" "jobs" {',
      '  name = "jobs"',
      "}",
    ].join("\n");

    expect(terraformToSummaries(source, "main.tf", PACKS)).toHaveLength(1);
  });
});

// An index that copies part of an item serves those fields and no
// others. A reader asking for anything else gets nothing back and no
// error from the store, which is why the declaration matters.
const NARROW_INDEX = `
resource "aws_dynamodb_table" "ledger" {
  name      = "ledger-v2"
  hash_key  = "entry_id"
  range_key = "created_at"

  global_secondary_index {
    name            = "by-tenant-v2"
    hash_key        = "tenant_id"
    range_key       = "created_at"
    projection_type = "INCLUDE"
    non_key_attributes = [
      "status",
      "headline",
    ]
  }

  global_secondary_index {
    name            = "by-edition-v1"
    hash_key        = "entry_id"
    projection_type = "ALL"
  }

  global_secondary_index {
    name            = "keys-only-v1"
    hash_key        = "status"
    projection_type = "KEYS_ONLY"
  }
}
`;

describe("an index that copies part of an item", () => {
  const summaries = terraformToSummaries(NARROW_INDEX, "main.tf", PACKS);
  const byAccessPath = (path: string) =>
    readStorageContractMetadata(
      summaries.find((summary) =>
        summary.identity.name.endsWith(`#${path}`),
      ) as BehavioralSummary,
    );

  it("says every field it can serve, its own keys and the table's included", () => {
    const contract = byAccessPath("by-tenant-v2");

    expect(contract?.fieldSet).toBe("exhaustive");
    expect(contract?.fields?.map((field) => field.name).sort()).toEqual([
      "created_at",
      "entry_id",
      "headline",
      "status",
      "tenant_id",
    ]);
  });

  it("says nothing about fields for an index that copies the whole item", () => {
    const contract = byAccessPath("by-edition-v1");

    expect(contract?.fieldSet).toBe("partial");
    expect(contract?.fields?.map((field) => field.name)).toEqual(["entry_id"]);
  });

  it("serves only keys when that is all it copies", () => {
    const contract = byAccessPath("keys-only-v1");

    expect(contract?.fieldSet).toBe("exhaustive");
    expect(contract?.fields?.map((field) => field.name).sort()).toEqual([
      "created_at",
      "entry_id",
      "status",
    ]);
  });

  it("leaves the table itself saying what it always said", () => {
    const table = summaries.find(
      (summary) => !summary.identity.name.includes("#"),
    ) as BehavioralSummary;

    expect(readStorageContractMetadata(table)?.fieldSet).toBe("partial");
  });
});

/**
 * A pack for a provider nobody ships, so what the reader does with a
 * metric and with a resource that reads one is visible without any
 * shipped provider's vocabulary being involved.
 */
const SIGNALS: TerraformPack = {
  name: "test-signals",
  provider: "signals",
  resources: [
    {
      resource: "signals_counter",
      providerVersions: ">=1 <2",
      boundary: {
        kind: "metric",
        metricSystem: "signals",
        metricTypeTemplate: "signals.example/counters/{name}",
        values: {
          attribute: "shape.value_type",
          means: { SPREAD: "histogram", SCALAR: "number" },
        },
        accumulates: {
          attribute: "shape.reset",
          means: { NEVER: "cumulative", EACH_WINDOW: "delta" },
        },
      },
    },
    {
      resource: "signals_watch",
      providerVersions: ">=1 <2",
      boundary: {
        kind: "metric-reading",
        metricSystem: "signals",
        readingBlocks: ["rules", "over_threshold"],
        identifies: { from: "query", attribute: "selector", key: "signal.id" },
        comparesTo: { attribute: "limit", whenSet: "number" },
        reducesTo: {
          attribute: "window.reducer",
          means: { MEDIAN: "number", EVERY_BUCKET: "histogram" },
        },
      },
    },
  ],
};

const SIGNAL_CONFIGURATION = `
resource "signals_counter" "refusals" {
  name = "\${var.environment}-refusals"

  shape {
    value_type = "SPREAD"
    reset      = "EACH_WINDOW"
  }
}

resource "signals_watch" "refusals_climbing" {
  rules {
    over_threshold {
      selector = "signal.id=\\"signals.example/counters/\${var.environment}-refusals\\" AND region=\\"west\\""
      limit    = 5

      window {
        reducer = "MEDIAN"
      }
    }
  }

  rules {
    over_threshold {
      selector = "signal.id ="
    }
  }

  rules {
    over_threshold {
      limit = 9
    }
  }
}
`;

describe("a metric one resource declares and another reads", () => {
  const summaries = terraformToSummaries(SIGNAL_CONFIGURATION, "signals.tf", {
    packs: [SIGNALS],
  });
  const named = (name: string) =>
    summaries.find((summary) => summary.identity.name === name);

  it("gives the metric the identity the deployed series has", () => {
    const metric = named("signals_counter.refusals");

    expect(metric?.kind).toBe("library");
    expect(metric?.identity.boundaryBinding?.semantics).toEqual({
      name: "metric",
      metricSystem: "signals",
      metricType: "signals.example/counters/{var.environment}-refusals",
    });
  });

  it("says what the metric measures in the words the pack translated to", () => {
    expect(
      readMetricContractMetadata(
        named("signals_counter.refusals") as BehavioralSummary,
      ),
    ).toEqual({ values: "histogram", accumulates: "delta" });
  });

  it("says what a rule needs, and how a fix to it would be written", () => {
    expect(
      readMetricReadingMetadata(
        named("signals_watch.refusals_climbing#0") as BehavioralSummary,
      ),
    ).toEqual({
      comparesTo: "number",
      reducesTo: "number",
      reduction: {
        setting: "window.reducer",
        leaves: { MEDIAN: "number", EVERY_BUCKET: "histogram" },
      },
    });
  });

  it("leaves out what a rule states nothing about", () => {
    expect(
      readMetricReadingMetadata(
        named("signals_watch.refusals_climbing#1") as BehavioralSummary,
      ),
    ).toEqual({
      reduction: {
        setting: "window.reducer",
        leaves: { MEDIAN: "number", EVERY_BUCKET: "histogram" },
      },
    });
  });

  it("reads each rule as its own consumer, spelling the metric the same way", () => {
    const reading = named("signals_watch.refusals_climbing#0");

    expect(reading?.kind).toBe("consumer");
    expect(reading?.identity.boundaryBinding?.semantics).toMatchObject({
      metricType: "signals.example/counters/{var.environment}-refusals",
    });
  });

  it("says a rule whose selector it could not read is about no metric", () => {
    const unreadable = named("signals_watch.refusals_climbing#1");

    expect(unreadable?.identity.boundaryBinding?.semantics).toMatchObject({
      metricType: null,
    });
  });

  it("says the same of a rule that states no selector at all", () => {
    const unsaid = named("signals_watch.refusals_climbing#2");

    expect(unsaid?.identity.boundaryBinding?.semantics).toMatchObject({
      metricType: null,
    });
    expect(
      readMetricReadingMetadata(unsaid as BehavioralSummary),
    ).toMatchObject({ comparesTo: "number" });
  });
});

describe("a pack that only wants the metric's identity", () => {
  const summaries = terraformToSummaries(SIGNAL_CONFIGURATION, "signals.tf", {
    packs: [
      {
        name: "test-signals-bare",
        provider: "signals",
        resources: SIGNALS.resources.map((pattern) => ({
          ...pattern,
          boundary:
            pattern.boundary.kind === "metric"
              ? {
                  kind: "metric",
                  metricSystem: "signals",
                  metricTypeTemplate: "signals.example/counters/{name}",
                }
              : {
                  kind: "metric-reading",
                  metricSystem: "signals",
                  readingBlocks: ["rules", "over_threshold"],
                  identifies: {
                    from: "query",
                    attribute: "selector",
                    key: "signal.id",
                  },
                },
        })),
      },
    ],
  });
  const named = (name: string) =>
    summaries.find((summary) => summary.identity.name === name);

  it("says nothing about what either side measures or needs", () => {
    expect(
      readMetricContractMetadata(
        named("signals_counter.refusals") as BehavioralSummary,
      ),
    ).toEqual({});
    expect(
      readMetricReadingMetadata(
        named("signals_watch.refusals_climbing#0") as BehavioralSummary,
      ),
    ).toEqual({});
  });
});

/**
 * A counter whose name is written down, and a watch that spells the
 * same metric through a reference rather than by copying the string.
 */
const REFERRING_CONFIGURATION = `
resource "signals_counter" "refused" {
  name = "edp-sweep-refused"

  shape {
    value_type = "SPREAD"
  }
}

resource "signals_watch" "refused_sustained" {
  rules {
    over_threshold {
      selector = "signal.id=\\"signals.example/counters/\${signals_counter.refused.name}\\" AND region=\\"west\\""
      limit    = 0
    }
  }

  rules {
    over_threshold {
      selector = "signal.id=\\"\${signals_counter.refused.id}\\""
    }
  }

  rules {
    over_threshold {
      selector = "signal.id=\\"signals.example/counters/\${signals_counter.absent.name}\\""
    }
  }

  rules {
    over_threshold {
      selector = "signal.id=\\"signals.example/counters/\${var.environment}-refused\\""
    }
  }
}
`;

describe("an interpolation that refers to another resource", () => {
  const metricTypeOf = (source: string, name: string) =>
    (
      terraformToSummaries(source, "signals.tf", { packs: [SIGNALS] }).find(
        (summary) => summary.identity.name === name,
      )?.identity.boundaryBinding?.semantics as { metricType?: string | null }
    )?.metricType;

  it("takes the value the resource it refers to states", () => {
    expect(
      metricTypeOf(
        REFERRING_CONFIGURATION,
        "signals_watch.refused_sustained#0",
      ),
    ).toBe("signals.example/counters/edp-sweep-refused");
  });

  it("spells the metric the way the resource declaring it does", () => {
    expect(
      metricTypeOf(REFERRING_CONFIGURATION, "signals_counter.refused"),
    ).toBe("signals.example/counters/edp-sweep-refused");
  });

  it("leaves a hole for an attribute the deployment fills in", () => {
    expect(
      metricTypeOf(
        REFERRING_CONFIGURATION,
        "signals_watch.refused_sustained#1",
      ),
    ).toBe("{signals_counter.refused.id}");
  });

  it("leaves a hole for a resource the configuration does not state", () => {
    expect(
      metricTypeOf(
        REFERRING_CONFIGURATION,
        "signals_watch.refused_sustained#2",
      ),
    ).toBe("signals.example/counters/{signals_counter.absent.name}");
  });

  it("leaves a variable as the hole it has always been", () => {
    expect(
      metricTypeOf(
        REFERRING_CONFIGURATION,
        "signals_watch.refused_sustained#3",
      ),
    ).toBe("signals.example/counters/{var.environment}-refused");
  });

  it("follows a reference whose own value refers to a third resource", () => {
    const chained = `
resource "signals_counter" "prefix" {
  name = "edp"
}

resource "signals_counter" "middle" {
  name = "\${signals_counter.prefix.name}-sweep"
}

resource "signals_counter" "top" {
  name = "\${signals_counter.middle.name}-refused"
}
`;

    expect(metricTypeOf(chained, "signals_counter.top")).toBe(
      "signals.example/counters/edp-sweep-refused",
    );
  });

  it("stops a chain longer than the reader follows, leaving the hole", () => {
    const links = ["one", "two", "three", "four", "five", "six"];
    const deep = links
      .map((link, index) =>
        [
          `resource "signals_counter" "${link}" {`,
          index === 0
            ? `  name = "edp"`
            : `  name = "\${signals_counter.${links[index - 1]}.name}-${link}"`,
          "}",
        ].join("\n"),
      )
      .join("\n");

    expect(metricTypeOf(deep, "signals_counter.six")).toBe(
      "signals.example/counters/{signals_counter.one.name}-two-three-four-five-six",
    );
  });

  it("leaves two resources that refer to each other as they were written", () => {
    const circular = `
resource "signals_counter" "ping" {
  name = "\${signals_counter.pong.name}-ping"
}

resource "signals_counter" "pong" {
  name = "\${signals_counter.ping.name}-pong"
}
`;

    expect(metricTypeOf(circular, "signals_counter.ping")).toBe(
      "signals.example/counters/{signals_counter.pong.name}-ping",
    );
  });

  it("resolves a reference to a resource another file in the module states", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-tf-refs-"));
    tempDirs.push(dir);
    fs.writeFileSync(
      path.join(dir, "counters.tf"),
      [
        'resource "signals_counter" "refused" {',
        '  name = "edp-refused"',
        "}",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(dir, "watches.tf"),
      [
        'resource "signals_watch" "sustained" {',
        "  rules {",
        "    over_threshold {",
        '      selector = "signal.id=\\"signals.example/counters/${signals_counter.refused.name}\\""',
        "    }",
        "  }",
        "}",
      ].join("\n"),
    );

    const watch = terraformFileToSummaries(dir, { packs: [SIGNALS] }).find(
      (summary) => summary.identity.name === "signals_watch.sustained#0",
    );

    expect(
      (watch?.identity.boundaryBinding?.semantics as { metricType?: string })
        ?.metricType,
    ).toBe("signals.example/counters/edp-refused");
  });
});

// A `locals` entry states a value as plainly as a resource does, and a
// module that names its table once and refers to it everywhere is the
// reason to read them.
const LOCALS = `
locals {
  table_name  = "orders-v1"
  scoped_name = "\${var.environment}-orders-v1"
}

resource "aws_dynamodb_table" "orders" {
  name      = local.table_name
  hash_key  = "order_id"
}

resource "aws_dynamodb_table" "scoped" {
  name      = local.scoped_name
  hash_key  = "order_id"
}

resource "aws_dynamodb_table" "missing" {
  name      = local.never_stated
  hash_key  = "order_id"
}
`;

describe("a name a locals block states", () => {
  const summaries = terraformToSummaries(LOCALS, "main.tf", PACKS);
  const physical = (label: string) =>
    readStorageContractMetadata(
      summaries.find((summary) =>
        summary.identity.name.endsWith(label),
      ) as BehavioralSummary,
    )?.physicalTable;

  it("reads a literal local as the name it states", () => {
    expect(physical("orders")).toBe("orders-v1");
  });

  it("keeps a hole for a local built from a variable", () => {
    expect(physical("scoped")).toBe("{var.environment}-orders-v1");
  });

  it("keeps a hole for a local the configuration never states", () => {
    expect(physical("missing")).toBe("{local.never_stated}");
  });
});

/**
 * A provider that writes a table's columns as JSON, keeps its tables in
 * a namespace, and decides which store a resource is from an attribute
 * that states an engine and a release together.
 */
const WAREHOUSE: TerraformPack = {
  name: "test-warehouse",
  provider: "warehouse",
  resources: [
    {
      resource: "warehouse_table",
      providerVersions: ">=1 <2",
      boundary: {
        kind: "storage",
        storageSystem: "warehouse",
        nameAttribute: "table_id",
        scopeAttribute: "dataset_id",
        fieldSet: "none",
        fieldsFromJson: {
          attribute: "schema",
          nameKey: "name",
          typeKey: "type",
          requires: { key: "mode", values: ["REQUIRED"] },
        },
      },
    },
    {
      resource: "warehouse_ledger",
      providerVersions: ">=1 <2",
      boundary: {
        kind: "storage",
        storageSystem: "warehouse",
        nameAttribute: "table_id",
        fieldSet: "none",
        // A provider whose schema gives a column a name and no more.
        fieldsFromJson: { attribute: "schema", nameKey: "name" },
      },
    },
    {
      resource: "warehouse_server",
      providerVersions: ">=1 <2",
      boundary: {
        kind: "storage",
        storageSystem: {
          attribute: "release",
          matches: "prefix",
          means: { FLINT_: "flint", EMBER_: "ember" },
        },
        declares: "store",
        fieldSet: "none",
      },
    },
  ],
};

const WAREHOUSE_CONFIGURATION = `
resource "warehouse_dataset" "analytics" {
  dataset_id = "analytics"
}

resource "warehouse_table" "orders" {
  dataset_id = warehouse_dataset.analytics.dataset_id
  table_id   = "orders"

  schema = <<EOF
[
  { "name": "order_id", "type": "STRING", "mode": "REQUIRED" },
  { "name": "placed_at", "type": "TIMESTAMP" }
]
EOF
}

resource "warehouse_table" "sessions" {
  dataset_id = "\${var.environment}_analytics"
  table_id   = "sessions"
  schema     = file("schema/sessions.json")
}

resource "warehouse_table" "partial" {
  table_id = "partial"

  schema = <<EOF
[
  "order_id",
  { "type": "STRING" },
  { "name": "placed_at" }
]
EOF
}

resource "warehouse_table" "unreadable" {
  dataset_id = "analytics"
  table_id   = "unreadable"
  schema     = "[1, 2, 3]"
}

resource "warehouse_ledger" "entries" {
  table_id = "entries"
  schema   = "[{ \\"name\\": \\"entry_id\\" }]"
}

resource "warehouse_server" "reporting" {
  release = "EMBER_8_0_31"
}

resource "warehouse_server" "counting" {
  release = 8
}
`;

describe("a store whose fields and namespace are attributes", () => {
  const summaries = terraformToSummaries(
    WAREHOUSE_CONFIGURATION,
    "warehouse.tf",
    { packs: [WAREHOUSE] },
  );
  const named = (name: string) =>
    summaries.find(
      (summary) => summary.identity.name === name,
    ) as BehavioralSummary;

  it("reads every column a JSON schema states, and calls the list complete", () => {
    const contract = readStorageContractMetadata(
      named("warehouse_table.orders"),
    );
    expect(contract?.fieldSet).toBe("exhaustive");
    expect(contract?.fields).toEqual([
      { name: "order_id", type: "STRING", nullable: false },
      { name: "placed_at", type: "TIMESTAMP", nullable: true },
    ]);
  });

  it("puts the table in the namespace its dataset reference resolves to", () => {
    expect(
      named("warehouse_table.orders").identity.boundaryBinding?.semantics,
    ).toMatchObject({ scope: "analytics", container: "orders" });
  });

  it("keeps a namespace hole the deploy fills in", () => {
    expect(
      named("warehouse_table.sessions").identity.boundaryBinding?.semantics,
    ).toMatchObject({ scope: "{var.environment}_analytics" });
  });

  it("records no columns for a schema a file supplies", () => {
    const contract = readStorageContractMetadata(
      named("warehouse_table.sessions"),
    );
    expect(contract?.fieldSet).toBe("none");
    expect(contract?.fields).toBeUndefined();
  });

  it("picks the store whose prefix the release starts with", () => {
    expect(
      named("warehouse_server.reporting").identity.boundaryBinding?.semantics,
    ).toMatchObject({ storageSystem: "ember" });
  });

  it("reads a server whose release is not text, with no engine on it", () => {
    const server = named("warehouse_server.counting");
    expect(server.identity.boundaryBinding?.semantics).toMatchObject({
      storageSystem: null,
    });
    expect(server.gaps.map((gap) => gap.description)).toEqual([
      '"release" states an engine this run could not settle, so which store this is stays unknown and it pairs with an access on any engine.',
    ]);
  });

  it("puts a table that states no namespace in the default one", () => {
    expect(
      named("warehouse_table.partial").identity.boundaryBinding?.semantics,
    ).toMatchObject({ scope: "default" });
  });

  it("keeps the columns of a schema it can read and drops the rest", () => {
    const contract = readStorageContractMetadata(
      named("warehouse_table.partial"),
    );
    expect(contract?.fieldSet).toBe("exhaustive");
    expect(contract?.fields).toEqual([{ name: "placed_at", nullable: true }]);
  });

  it("records no columns when nothing in the schema names one", () => {
    const contract = readStorageContractMetadata(
      named("warehouse_table.unreadable"),
    );
    expect(contract?.fieldSet).toBe("none");
    expect(contract?.fields).toBeUndefined();
  });

  it("gives a column no type and no nullability when the entry asks for neither", () => {
    expect(
      readStorageContractMetadata(named("warehouse_ledger.entries"))?.fields,
    ).toEqual([{ name: "entry_id" }]);
  });
});

/** A provider whose alarm writes the metric it watches in attributes. */
const SIGNALS_BY_ATTRIBUTE: TerraformPack = {
  name: "test-signals-attributes",
  provider: "signals",
  resources: [
    {
      resource: "signals_filter",
      providerVersions: ">=1 <2",
      boundary: {
        kind: "metric",
        metricSystem: "signals",
        metricTypeTemplate: "{publishes.space}/{publishes.counter}",
      },
    },
    {
      resource: "signals_alarm",
      providerVersions: ">=1 <2",
      boundary: {
        kind: "metric-reading",
        metricSystem: "signals",
        readingBlocks: [],
        identifies: { from: "attributes", template: "{space}/{counter}" },
        comparesTo: { attribute: "limit", whenSet: "number" },
      },
    },
  ],
};

const ATTRIBUTE_IDENTITY = `
resource "signals_filter" "refusals" {
  publishes {
    space   = "OrderService"
    counter = "Refusals"
  }
}

resource "signals_alarm" "refusals_climbing" {
  space   = "OrderService"
  counter = "Refusals"
  limit   = 5
}

resource "signals_alarm" "unnamed" {
  limit = 5
}
`;

describe("a metric identity built from attributes", () => {
  const summaries = terraformToSummaries(ATTRIBUTE_IDENTITY, "signals.tf", {
    packs: [SIGNALS_BY_ATTRIBUTE],
  });
  const metricType = (name: string) => {
    const semantics = summaries.find((summary) =>
      summary.identity.name.startsWith(name),
    )?.identity.boundaryBinding?.semantics;
    return semantics?.name === "metric" ? semantics.metricType : undefined;
  };

  it("spells the declaring side from the attributes the template names", () => {
    expect(metricType("signals_filter.refusals")).toBe("OrderService/Refusals");
  });

  it("spells the reading side the same way, so the two pair", () => {
    expect(metricType("signals_alarm.refusals_climbing")).toBe(
      "OrderService/Refusals",
    );
  });

  it("leaves a reading that fills only part of the template with no metric", () => {
    expect(metricType("signals_alarm.unnamed")).toBeNull();
  });
});
