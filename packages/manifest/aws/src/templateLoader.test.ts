import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  loadCloudFormationDocument,
  loadCloudFormationTemplate,
  readResourceLines,
  refTarget,
} from "./templateLoader.js";

const tempFiles: string[] = [];

function writeTemp(name: string, content: string): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cfn-")), name);
  fs.writeFileSync(file, content);
  tempFiles.push(path.dirname(file));
  return file;
}

afterEach(() => {
  for (const dir of tempFiles.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("loadCloudFormationTemplate", () => {
  it("reads the list forms of the intrinsics without warning", () => {
    const file = writeTemp(
      "template.yaml",
      [
        "Resources:",
        "  Fn:",
        "    Type: AWS::Serverless::Function",
        "    Properties:",
        "      Role: !GetAtt [FnRole, Arn]",
        "      When: !If [IsProd, prod-table, dev-table]",
        "      Name: !Join ['-', [svc, prod]]",
        "      Same: !Equals [!Ref Stage, prod]",
        "      Sub: !Sub ['x-${A}', { A: !Ref Stage }]",
      ].join("\n"),
    );

    const warnings: unknown[] = [];
    const wasEmit = process.emitWarning;
    process.emitWarning = ((...args: unknown[]) => {
      warnings.push(args);
    }) as typeof process.emitWarning;
    let props: Record<string, unknown>;
    try {
      const template = loadCloudFormationTemplate(file);
      props = template.Resources?.Fn?.Properties as Record<string, unknown>;
    } finally {
      process.emitWarning = wasEmit;
    }

    expect(warnings).toEqual([]);
    expect(props.Role).toEqual({ "Fn::GetAtt": ["FnRole", "Arn"] });
    expect(props.When).toEqual(["IsProd", "prod-table", "dev-table"]);
    expect(props.Same).toEqual([{ Ref: "Stage" }, "prod"]);
  });

  it("parses YAML templates and resolves intrinsic shorthand tags", () => {
    const file = writeTemp(
      "template.yaml",
      [
        "Resources:",
        "  Fn:",
        "    Type: AWS::Serverless::Function",
        "    Properties:",
        "      Role: !GetAtt FnRole.Arn",
        "      Queue: !Ref OrdersQueue",
        "      Name: !Sub 'svc-${AWS::Region}'",
      ].join("\n"),
    );
    const template = loadCloudFormationTemplate(file);
    const props = template.Resources?.Fn?.Properties as Record<string, unknown>;
    expect(props.Role).toEqual({ "Fn::GetAtt": ["FnRole", "Arn"] });
    expect(props.Queue).toEqual({ Ref: "OrdersQueue" });
    expect(props.Name).toBe("svc-${AWS::Region}");
  });

  it("resolves !GetAtt without a dot to a single-element path", () => {
    const file = writeTemp(
      "template.yaml",
      ["Resources:", "  R:", "    Properties:", "      X: !GetAtt Solo"].join(
        "\n",
      ),
    );
    const template = loadCloudFormationTemplate(file);
    const props = template.Resources?.R?.Properties as Record<string, unknown>;
    expect(props.X).toEqual({ "Fn::GetAtt": ["Solo"] });
  });

  it("splits !GetAtt on the first dot only, keeping a nested stack's output name whole", () => {
    const file = writeTemp(
      "template.yaml",
      [
        "Resources:",
        "  R:",
        "    Properties:",
        "      X: !GetAtt Orders.Outputs.QueueUrl",
      ].join("\n"),
    );

    const template = loadCloudFormationTemplate(file);
    const props = template.Resources?.R?.Properties as Record<string, unknown>;

    expect(props.X).toEqual({ "Fn::GetAtt": ["Orders", "Outputs.QueueUrl"] });
  });

  it("parses .json templates as JSON", () => {
    const file = writeTemp(
      "template.json",
      JSON.stringify({ Resources: { Api: { Type: "AWS::Serverless::Api" } } }),
    );
    const template = loadCloudFormationTemplate(file);
    expect(template.Resources?.Api?.Type).toBe("AWS::Serverless::Api");
  });

  it("throws when the file is missing", () => {
    expect(() => loadCloudFormationTemplate("/nope/missing.yaml")).toThrow(
      /not found/,
    );
  });

  it("throws when the parsed value is not an object", () => {
    const file = writeTemp("template.yaml", "just a string");
    expect(() => loadCloudFormationTemplate(file)).toThrow(/not an object/);
  });
});

describe("loadCloudFormationDocument", () => {
  it("says which line each resource of a YAML template starts on", () => {
    const file = writeTemp(
      "template.yaml",
      [
        "Resources:",
        "  # the queue",
        "  Orders:",
        "    Type: AWS::SQS::Queue",
        "  OrdersDlq:",
        "    Type: AWS::SQS::Queue",
      ].join("\n"),
    );

    const { resourceLines } = loadCloudFormationDocument(file);

    expect(Object.fromEntries(resourceLines)).toEqual({
      Orders: 3,
      OrdersDlq: 5,
    });
  });

  it("reads the lines of a JSON template the same way", () => {
    const file = writeTemp(
      "template.json",
      JSON.stringify(
        { Resources: { Orders: { Type: "AWS::SQS::Queue" } } },
        null,
        2,
      ),
    );

    expect(loadCloudFormationDocument(file).resourceLines.get("Orders")).toBe(
      3,
    );
  });
});

describe("readResourceLines", () => {
  it("gives no lines for a document without a Resources map", () => {
    expect(readResourceLines("Resources: [a, b]\n").size).toBe(0);
    expect(readResourceLines("Resources:\n  ? [a]\n  : x\n").size).toBe(0);
  });

  it("reads the lines of another section when it's given one", () => {
    expect(
      readResourceLines("service: a\nfunctions:\n  one: {}\n", "functions"),
    ).toEqual(new Map([["one", 3]]));
  });
});

describe("refTarget", () => {
  it("returns bare strings as-is", () => {
    expect(refTarget("OrdersQueue")).toBe("OrdersQueue");
  });

  it("reads { Ref } objects", () => {
    expect(refTarget({ Ref: "OrdersQueue" })).toBe("OrdersQueue");
  });

  it("reads the logical id from a nested stack's dotted Fn::GetAtt", () => {
    expect(refTarget({ "Fn::GetAtt": "Orders.Outputs.QueueUrl" })).toBe(
      "Orders",
    );
  });

  it("reads the logical id from Fn::GetAtt", () => {
    expect(refTarget({ "Fn::GetAtt": ["OrdersQueue", "Arn"] })).toBe(
      "OrdersQueue",
    );
  });

  it("reads the logical id from a dotted Fn::GetAtt string", () => {
    expect(refTarget({ "Fn::GetAtt": "OrdersQueue.Arn" })).toBe("OrdersQueue");
    expect(refTarget({ "Fn::GetAtt": "OrdersQueue" })).toBe("OrdersQueue");
  });

  it("returns null for unresolvable shapes", () => {
    expect(refTarget(null)).toBeNull();
    expect(refTarget(42)).toBeNull();
    expect(refTarget({ "Fn::GetAtt": [] })).toBeNull();
    expect(refTarget({ other: true })).toBeNull();
  });
});
