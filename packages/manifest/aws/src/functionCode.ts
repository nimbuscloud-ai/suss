/**
 * Where a function's code is, as far as its template says.
 *
 * The Lambda pack asks this to find the handler's file. The runtime
 * summaries ask it to say which code runs in the function, and the route
 * summaries to point at the handler. All three have to agree. If one side
 * finds the handler and the other says the code is unknown, a check
 * between them reports a queue or a variable as missing.
 */

import type { CloudFormationResource } from "./templateLoader.js";

export type FunctionCode =
  /** A folder the template gives as text. `codeUri` is the text as written. */
  | { kind: "folder"; codeUri: string }
  /** A SAM function that doesn't say, which `sam build` builds from the template's folder. */
  | { kind: "templateFolder" }
  /** An archive in a bucket, or a location that is only known at deploy time. */
  | { kind: "builtElsewhere" }
  /** Code written in the template itself, or a container image. The handler isn't in any file of the project. */
  | { kind: "noFile" };

/** Takes the resource with `Globals` already applied, since a function may get its `CodeUri` there. */
export function readFunctionCode(
  resource: CloudFormationResource,
): FunctionCode {
  const props = resource.Properties ?? {};
  // SAM uses the inline code even when `Globals` gives a `CodeUri` too.
  if (
    props.InlineCode !== undefined ||
    props.ImageUri !== undefined ||
    props.PackageType === "Image"
  ) {
    return { kind: "noFile" };
  }

  const codeUri = props.CodeUri ?? "";
  if (typeof codeUri !== "string" || codeUri.startsWith("s3://")) {
    return { kind: "builtElsewhere" };
  }

  if (codeUri.trim() !== "") {
    return { kind: "folder", codeUri };
  }

  return resource.Type === "AWS::Serverless::Function"
    ? { kind: "templateFolder" }
    : { kind: "builtElsewhere" };
}
