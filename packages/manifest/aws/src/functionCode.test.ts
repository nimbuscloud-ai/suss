import { describe, expect, it } from "vitest";

import { readFunctionCode } from "./functionCode.js";

describe("readFunctionCode", () => {
  const samFunction = (properties: Record<string, unknown>) =>
    readFunctionCode({
      Type: "AWS::Serverless::Function",
      Properties: { Handler: "orders.enqueueOrder", ...properties },
    }).kind;

  it("gives a folder back the way the template writes it", () => {
    expect(
      readFunctionCode({
        Type: "AWS::Serverless::Function",
        Properties: { CodeUri: "./src/" },
      }),
    ).toEqual({ kind: "folder", codeUri: "./src/" });
  });

  it("says a SAM function that gives no location is in the template's folder", () => {
    expect(samFunction({})).toBe("templateFolder");
    expect(samFunction({ CodeUri: "" })).toBe("templateFolder");
  });

  it.each([
    ["a bucket and a key", { Bucket: "builds", Key: "orders.zip" }],
    ["an S3 address", "s3://builds/orders.zip"],
    ["an intrinsic", { "Fn::Sub": "${BuildFolder}/orders" }],
  ])("says the code is built elsewhere for a CodeUri that is %s", (_, uri) => {
    expect(samFunction({ CodeUri: uri })).toBe("builtElsewhere");
  });

  it("says the same for a plain Lambda function, whose Code is always an archive", () => {
    expect(
      readFunctionCode({
        Type: "AWS::Lambda::Function",
        Properties: { Code: { S3Bucket: "builds", S3Key: "orders.zip" } },
      }).kind,
    ).toBe("builtElsewhere");
  });

  it("says there is no file for inline code or an image, even with a CodeUri from Globals", () => {
    const inline = { InlineCode: "exports.handler = async () => {};" };

    expect(samFunction(inline)).toBe("noFile");
    expect(samFunction({ ...inline, CodeUri: "./src" })).toBe("noFile");
    expect(samFunction({ PackageType: "Image" })).toBe("noFile");
    expect(samFunction({ ImageUri: "orders:3" })).toBe("noFile");
  });
});
