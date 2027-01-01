import { describe, expect, it } from "vitest";

import { readRuntimeContractMetadata } from "@suss/behavioral-ir";

import { cloudFormationToSummaries } from "./index.js";

import type {
  BehavioralSummary,
  RuntimeContractMetadata,
} from "@suss/behavioral-ir";

function pickRuntimeConfig(
  summaries: BehavioralSummary[],
): BehavioralSummary[] {
  return summaries.filter(
    (s) => s.identity.boundaryBinding?.semantics.name === "runtime-config",
  );
}

function readEnvVars(summary: BehavioralSummary): RuntimeContractMetadata {
  return readRuntimeContractMetadata(summary) ?? {};
}

describe("buildRuntimeConfigSummaries — Lambda", () => {
  it("emits one summary per AWS::Lambda::Function with template-declared env vars", () => {
    const summaries = pickRuntimeConfig(
      cloudFormationToSummaries({
        Resources: {
          MyFn: {
            Type: "AWS::Lambda::Function",
            Properties: {
              Environment: {
                Variables: { DATABASE_URL: "x", STRIPE_KEY: "y" },
              },
            },
          },
        },
      }),
    );
    expect(summaries).toHaveLength(1);
    const meta = readEnvVars(summaries[0]);
    expect(meta.envVars).toContain("DATABASE_URL");
    expect(meta.envVars).toContain("STRIPE_KEY");
    expect(meta.envVarSources?.DATABASE_URL).toBe("template");
    expect(meta.envVarSources?.STRIPE_KEY).toBe("template");
  });

  it("gives a function the section's variables, marked as the section's", () => {
    const summaries = pickRuntimeConfig(
      cloudFormationToSummaries({
        Globals: {
          Function: {
            Environment: {
              Variables: { LOG_LEVEL: "info", TABLE_NAME: { Ref: "Shared" } },
            },
          },
        },
        Resources: {
          MyFn: {
            Type: "AWS::Serverless::Function",
            Properties: {
              Environment: { Variables: { TABLE_NAME: { Ref: "Own" } } },
            },
          },
        },
      }),
    );
    const meta = readEnvVars(summaries[0]);
    expect(meta.envVars).toContain("LOG_LEVEL");
    expect(meta.envVarSources?.LOG_LEVEL).toBe("globals");
    // The function declares this one itself, so it is the source.
    expect(meta.envVarSources?.TABLE_NAME).toBe("template");
  });

  it("appends Lambda's platform-injected vars with source=platform", () => {
    const summaries = pickRuntimeConfig(
      cloudFormationToSummaries({
        Resources: {
          MyFn: {
            Type: "AWS::Lambda::Function",
            Properties: {},
          },
        },
      }),
    );
    const meta = readEnvVars(summaries[0]);
    expect(meta.envVars).toContain("AWS_REGION");
    expect(meta.envVars).toContain("AWS_LAMBDA_FUNCTION_NAME");
    expect(meta.envVarSources?.AWS_REGION).toBe("platform");
  });

  it("captures SAM Properties.CodeUri as codeScope", () => {
    const summaries = pickRuntimeConfig(
      cloudFormationToSummaries({
        Resources: {
          MyFn: {
            Type: "AWS::Serverless::Function",
            Properties: {
              CodeUri: "./src/myFn",
              Environment: { Variables: { OK: "yes" } },
            },
          },
        },
      }),
    );
    const codeScope = summaries[0].metadata?.codeScope as {
      kind: string;
      path?: string;
    };
    expect(codeScope.kind).toBe("codeUri");
    expect(codeScope.path).toBe("src/myFn");
  });

  it("records the Handler entry under the CodeUri", () => {
    const summaries = pickRuntimeConfig(
      cloudFormationToSummaries({
        Resources: {
          MyFn: {
            Type: "AWS::Serverless::Function",
            Properties: {
              CodeUri: "./src",
              Handler: "handlers/confirm.handler",
              Environment: { Variables: { OK: "yes" } },
            },
          },
        },
      }),
    );
    const codeScope = summaries[0].metadata?.codeScope as {
      kind: string;
      path?: string;
      entry?: string;
    };
    expect(codeScope.entry).toBe("src/handlers/confirm");
  });

  it("falls back to Metadata.SussCodeScope when no CodeUri is set", () => {
    const summaries = pickRuntimeConfig(
      cloudFormationToSummaries({
        Resources: {
          MyFn: {
            Type: "AWS::Lambda::Function",
            Properties: {},
            Metadata: { SussCodeScope: "src/handlers/myFn/" },
          },
        },
      }),
    );
    const codeScope = summaries[0].metadata?.codeScope as {
      kind: string;
      path?: string;
    };
    expect(codeScope.kind).toBe("codeUri");
    expect(codeScope.path).toBe("src/handlers/myFn");
  });

  it("emits codeScope.kind=unknown when neither CodeUri nor SussCodeScope is set", () => {
    const summaries = pickRuntimeConfig(
      cloudFormationToSummaries({
        Resources: {
          MyFn: {
            Type: "AWS::Lambda::Function",
            Properties: { Code: { S3Bucket: "x", S3Key: "y" } },
          },
        },
      }),
    );
    expect(summaries[0].metadata?.codeScope).toEqual({ kind: "unknown" });
  });

  describe("a SAM function without a folder", () => {
    const scopeOf = (
      properties: Record<string, unknown>,
      metadata?: Record<string, unknown>,
    ) => {
      const [summary] = pickRuntimeConfig(
        cloudFormationToSummaries({
          Resources: {
            EnqueueFn: {
              Type: "AWS::Serverless::Function",
              Properties: { Handler: "orders.enqueueOrder", ...properties },
              ...(metadata === undefined ? {} : { Metadata: metadata }),
            },
          },
        }),
      );
      return summary?.metadata?.codeScope;
    };

    it("gives the handler's file, measured from the template's folder", () => {
      expect(scopeOf({})).toEqual({
        kind: "unknown",
        entry: "orders",
        entryExport: "enqueueOrder",
      });
    });

    it("takes the folder from Metadata.SussCodeScope when there is one", () => {
      expect(scopeOf({}, { SussCodeScope: "src" })).toEqual({
        kind: "codeUri",
        path: "src",
      });
    });

    it.each([
      ["an archive in a bucket", { CodeUri: { Bucket: "b", Key: "k" } }],
      ["inline code", { InlineCode: "exports.enqueueOrder = () => {};" }],
      ["inline code and a CodeUri", { InlineCode: "", CodeUri: "src" }],
      ["a container image", { PackageType: "Image" }],
    ])("gives no file for %s", (_, properties) => {
      expect(scopeOf(properties)).toEqual({ kind: "unknown" });
    });
  });

  it("uses the resource's logicalId as the runtime instance name", () => {
    const summaries = pickRuntimeConfig(
      cloudFormationToSummaries({
        Resources: {
          CheckoutHandler: { Type: "AWS::Lambda::Function", Properties: {} },
        },
      }),
    );
    expect(summaries[0].identity.name).toBe("CheckoutHandler");
    if (
      summaries[0].identity.boundaryBinding?.semantics.name !== "runtime-config"
    ) {
      throw new Error("expected runtime-config semantics");
    }
    expect(
      summaries[0].identity.boundaryBinding.semantics.deploymentTarget,
    ).toBe("lambda");
    expect(summaries[0].identity.boundaryBinding.semantics.instanceName).toBe(
      "CheckoutHandler",
    );
  });

  it("says the same deployable unit on the identity as on the binding", () => {
    const summaries = pickRuntimeConfig(
      cloudFormationToSummaries({
        Resources: {
          CheckoutHandler: { Type: "AWS::Lambda::Function", Properties: {} },
        },
      }),
    );
    const semantics = summaries[0].identity.boundaryBinding?.semantics;
    if (semantics?.name !== "runtime-config") {
      throw new Error("expected runtime-config semantics");
    }
    expect(summaries[0].identity.deployableUnit).toEqual({
      deploymentTarget: semantics.deploymentTarget,
      instanceName: semantics.instanceName,
    });
  });
});

describe("buildRuntimeConfigSummaries — ECS task", () => {
  it("emits one summary per container in an AWS::ECS::TaskDefinition", () => {
    const summaries = pickRuntimeConfig(
      cloudFormationToSummaries({
        Resources: {
          MyTask: {
            Type: "AWS::ECS::TaskDefinition",
            Properties: {
              ContainerDefinitions: [
                {
                  Name: "api",
                  Environment: [
                    { Name: "PORT", Value: "8080" },
                    { Name: "DATABASE_URL", Value: "..." },
                  ],
                },
                {
                  Name: "worker",
                  Environment: [{ Name: "QUEUE_URL", Value: "..." }],
                },
              ],
            },
          },
        },
      }),
    );
    expect(summaries).toHaveLength(2);
    const apiSummary = summaries.find((s) => s.identity.name === "MyTask/api");
    const workerSummary = summaries.find(
      (s) => s.identity.name === "MyTask/worker",
    );
    expect(apiSummary).toBeDefined();
    expect(workerSummary).toBeDefined();
    expect(readEnvVars(apiSummary!).envVars).toContain("PORT");
    expect(readEnvVars(workerSummary!).envVars).toContain("QUEUE_URL");
  });

  it("appends ECS-specific platform-injected vars", () => {
    const summaries = pickRuntimeConfig(
      cloudFormationToSummaries({
        Resources: {
          T: {
            Type: "AWS::ECS::TaskDefinition",
            Properties: {
              ContainerDefinitions: [{ Name: "c", Environment: [] }],
            },
          },
        },
      }),
    );
    const meta = readEnvVars(summaries[0]);
    expect(meta.envVars).toContain("AWS_DEFAULT_REGION");
    expect(meta.envVars).toContain("ECS_CONTAINER_METADATA_URI_V4");
  });
});

describe("what recognized the resources", () => {
  const template = {
    Resources: {
      Worker: {
        Type: "AWS::Serverless::Function",
        Properties: {
          Runtime: "nodejs20.x",
          Environment: { Variables: { QUEUE_URL: { Ref: "Jobs" } } },
        },
      },
      Jobs: { Type: "AWS::SQS::Queue", Properties: {} },
    },
  };

  it("says cloudformation when the caller does not say otherwise", () => {
    const recognitions = new Set(
      cloudFormationToSummaries(template).map(
        (s) => s.identity.boundaryBinding?.recognition,
      ),
    );

    expect(recognitions).toEqual(new Set(["cloudformation"]));
  });

  it("carries another manifest language's name onto every binding it keys", () => {
    // A reader whose document compiles to these resource shapes reads
    // through this walk and points at the document a person wrote.
    const recognitions = new Set(
      cloudFormationToSummaries(template, { recognition: "serverless" }).map(
        (s) => s.identity.boundaryBinding?.recognition,
      ),
    );

    expect(recognitions).toEqual(new Set(["serverless"]));
  });

  it("records the language runtime the manifest declares", () => {
    const summaries = pickRuntimeConfig(cloudFormationToSummaries(template));

    expect(readEnvVars(summaries[0]).runtime).toBe("nodejs20.x");
  });
});

describe("buildRuntimeConfigSummaries — provenance precedence", () => {
  it("template wins when a name overlaps a platform-injected one", () => {
    const summaries = pickRuntimeConfig(
      cloudFormationToSummaries({
        Resources: {
          MyFn: {
            Type: "AWS::Lambda::Function",
            Properties: {
              Environment: { Variables: { AWS_REGION: "us-east-1" } },
            },
          },
        },
      }),
    );
    const meta = readEnvVars(summaries[0]);
    expect(meta.envVarSources?.AWS_REGION).toBe("template");
  });
});

describe("buildRuntimeConfigSummaries — unread env sources lower confidence", () => {
  it("lowers confidence when the template declares an unknown Transform macro", () => {
    const summaries = pickRuntimeConfig(
      cloudFormationToSummaries({
        Transform: ["AWS::Serverless-2016-10-31", "CustomEnvMacro"],
        Resources: {
          MyFn: {
            Type: "AWS::Serverless::Function",
            Properties: { Handler: "index.handler", Runtime: "nodejs22.x" },
          },
        },
      }),
    );
    expect(summaries[0]?.confidence).toEqual({
      source: "declared",
      level: "low",
      reason:
        "template uses Transform CustomEnvMacro, which can supply environment variables suss did not read",
    });
  });

  it("keeps high confidence for known transforms only", () => {
    const summaries = pickRuntimeConfig(
      cloudFormationToSummaries({
        Transform: "AWS::Serverless-2016-10-31",
        Resources: {
          MyFn: {
            Type: "AWS::Serverless::Function",
            Properties: { Handler: "index.handler", Runtime: "nodejs22.x" },
          },
        },
      }),
    );
    expect(summaries[0]?.confidence.level).toBe("high");
  });

  it("records that a function has layers, its own or from Globals", () => {
    const layersOf = (own: unknown, globals?: unknown) => {
      const [summary] = pickRuntimeConfig(
        cloudFormationToSummaries({
          ...(globals === undefined
            ? {}
            : { Globals: { Function: { Layers: globals } } }),
          Resources: {
            MyFn: {
              Type: "AWS::Serverless::Function",
              Properties: own === undefined ? {} : { Layers: own },
            },
          },
        }),
      );
      return readRuntimeContractMetadata(summary as BehavioralSummary)
        ?.hasLayers;
    };

    expect(layersOf([{ Ref: "Shared" }])).toBe(true);
    expect(layersOf(undefined, ["arn:aws:lambda:x:1:layer:agent:1"])).toBe(
      true,
    );
    expect(layersOf({ "Fn::If": ["Traced", ["a"], []] })).toBe(true);
    expect(layersOf([])).toBeUndefined();
    expect(layersOf(undefined)).toBeUndefined();
  });

  it("lowers confidence when Environment.Variables is not a static map or uses Fn::Transform", () => {
    const nonMap = pickRuntimeConfig(
      cloudFormationToSummaries({
        Resources: {
          MyFn: {
            Type: "AWS::Lambda::Function",
            Properties: {
              Environment: { Variables: "not-a-map" },
            },
          },
        },
      }),
    );
    expect(nonMap[0]?.confidence.level).toBe("low");

    const fnTransform = pickRuntimeConfig(
      cloudFormationToSummaries({
        Resources: {
          MyFn: {
            Type: "AWS::Lambda::Function",
            Properties: {
              Environment: {
                "Fn::Transform": { Name: "AWS::Include", Parameters: {} },
              },
            },
          },
        },
      }),
    );
    expect(fnTransform[0]?.confidence.level).toBe("low");
  });

  it("lowers confidence on an ECS container that loads EnvironmentFiles", () => {
    const summaries = pickRuntimeConfig(
      cloudFormationToSummaries({
        Resources: {
          MyTask: {
            Type: "AWS::ECS::TaskDefinition",
            Properties: {
              ContainerDefinitions: [
                {
                  Name: "with-file",
                  EnvironmentFiles: [
                    { Value: "arn:aws:s3:::cfg/app.env", Type: "s3" },
                  ],
                },
                {
                  Name: "plain",
                  Environment: [{ Name: "PORT", Value: "8080" }],
                },
              ],
            },
          },
        },
      }),
    );
    const withFile = summaries.find(
      (s) => s.identity.name === "MyTask/with-file",
    );
    const plain = summaries.find((s) => s.identity.name === "MyTask/plain");
    expect(withFile?.confidence).toEqual({
      source: "declared",
      level: "low",
      reason:
        "container loads EnvironmentFiles, whose environment variables are outside this template",
    });
    expect(plain?.confidence.level).toBe("high");
  });
});
