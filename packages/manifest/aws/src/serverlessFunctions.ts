/**
 * Reads AWS::Serverless::Function resources into a code-facing view:
 * which module and export each function points at, and which route and
 * non-route Events it declares.
 *
 * The contract readers expand SAM Events into API Gateway route summaries.
 * The code-side pairing needs something else from the template: where each
 * handler's implementation is, and which routes it is bound to. CodeUri
 * inheritance from Globals and the difference between Api and HttpApi
 * Events are handled here, so a framework pack does not work them out again.
 */

import { codeScopePath, parseHandler } from "@suss/ir-core";

import { readFunctionCode } from "./functionCode.js";
import { resourcesWithGlobals } from "./globals.js";
import {
  type CloudFormationResource,
  type CloudFormationTemplate,
  refTarget,
} from "./templateLoader.js";

/** A route-bearing SAM Event (`Type: Api` or `Type: HttpApi`). */
export interface ServerlessHttpRoute {
  /** Key of the event in the function's `Events` map. */
  eventId: string;
  /** "Api" (REST / API Gateway v1) or "HttpApi" (API Gateway v2). */
  eventType: "Api" | "HttpApi";
  /** HTTP method, uppercased. `"ANY"` for the catch-all. */
  method: string;
  /** Route path with `{param}` templating, verbatim from the template. */
  path: string;
  /** Logical id of the API resource the event targets, or null when implicit. */
  apiId: string | null;
}

/**
 * A recognized SAM Event that isn't an HTTP route (SQS, Schedule, SNS,
 * S3, and so on). These are reported rather than dropped, so the code
 * side can account for handlers it recognizes but deliberately doesn't
 * extract as HTTP.
 */
export interface ServerlessNonHttpEvent {
  eventId: string;
  /** Event `Type` verbatim (e.g. "SQS", "Schedule", "SNS"). */
  eventType: string;
}

export interface ServerlessFunctionInfo {
  /** Logical id of the AWS::Serverless::Function resource. */
  logicalId: string;
  /** Raw Handler string, e.g. "src/handlers/confirmToken.handler". */
  handler: string;
  /** Module-path portion of the handler, as `parseHandler` splits it. */
  modulePath: string;
  /** The function the handler points at, as `parseHandler` splits it. */
  exportName: string;
  /**
   * The folder the handler's module is in, measured from the template's
   * folder: the function's own CodeUri, or the one from `Globals`. It's
   * "." when the template doesn't give a folder, and null when the
   * handler isn't in a file, as with `InlineCode`.
   */
  codeUri: string | null;
  /** Set when the code is written in the template, is an archive or in S3, or is somewhere only a deploy knows. */
  codeElsewhere?: true;
  /** The `Runtime`, from the function or Globals, when the template states one. */
  runtime?: string;
  httpRoutes: ServerlessHttpRoute[];
  nonHttpEvents: ServerlessNonHttpEvent[];
}

// Every AWS reader spells a Handler the same way, and a Terraform
// configuration spells it that way too, so the reading lives in
// `@suss/ir-core` and this re-exports it.
export { type ParsedHandler, parseHandler } from "@suss/ir-core";

function handlerFolder(resource: CloudFormationResource): string | null {
  const code = readFunctionCode(resource);
  if (code.kind === "noFile") {
    return null;
  }

  // The caller joins this onto the template's folder, so that folder
  // itself is "." instead of the empty string.
  return code.kind === "folder" ? codeScopePath(code.codeUri) || "." : ".";
}

function isCodeElsewhere(
  handler: string,
  resource: CloudFormationResource,
): boolean {
  if (handler.includes("${")) {
    return true;
  }

  const code = readFunctionCode(resource);
  return code.kind === "folder"
    ? /^[a-z0-9]+:\/\/|\$\{|\.(zip|jar)$/i.test(code.codeUri)
    : code.kind !== "templateFolder";
}

function classifyEvents(events: Record<string, unknown>): {
  httpRoutes: ServerlessHttpRoute[];
  nonHttpEvents: ServerlessNonHttpEvent[];
} {
  const httpRoutes: ServerlessHttpRoute[] = [];
  const nonHttpEvents: ServerlessNonHttpEvent[] = [];

  for (const [eventId, raw] of Object.entries(events)) {
    if (raw === null || typeof raw !== "object") {
      continue;
    }
    const event = raw as {
      Type?: unknown;
      Properties?: Record<string, unknown>;
    };
    const type = typeof event.Type === "string" ? event.Type : "";
    if (type === "") {
      continue;
    }
    if (type !== "Api" && type !== "HttpApi") {
      nonHttpEvents.push({ eventId, eventType: type });
      continue;
    }
    const props = event.Properties ?? {};
    const method = String(props.Method ?? "").toUpperCase();
    const path = String(props.Path ?? "");
    if (method === "" || path === "") {
      // A route event missing its method or path can't bind, so record
      // it as a non-HTTP recognition and it still shows up in the
      // accounting.
      nonHttpEvents.push({ eventId, eventType: type });
      continue;
    }
    const apiRef =
      type === "Api" ? refTarget(props.RestApiId) : refTarget(props.ApiId);
    httpRoutes.push({
      eventId,
      eventType: type,
      method,
      path,
      apiId: apiRef,
    });
  }

  return { httpRoutes, nonHttpEvents };
}

/**
 * Read every AWS::Serverless::Function resource in the template into a
 * code-facing `ServerlessFunctionInfo`. Functions without a parseable
 * Handler are skipped, since there's no export to bind. Functions with
 * no Events still appear, with both event lists empty, so a consumer
 * can see them.
 */
export function readServerlessFunctions(
  template: CloudFormationTemplate,
): ServerlessFunctionInfo[] {
  const resources = resourcesWithGlobals(template);
  const out: ServerlessFunctionInfo[] = [];

  for (const [logicalId, resource] of Object.entries(resources)) {
    if (resource.Type !== "AWS::Serverless::Function") {
      continue;
    }
    const handlerRaw = resource.Properties?.Handler;
    if (typeof handlerRaw !== "string") {
      continue;
    }
    const runtimeRaw = resource.Properties?.Runtime;
    const runtime = typeof runtimeRaw === "string" ? runtimeRaw : undefined;
    const parsed = parseHandler(handlerRaw, runtime);
    if (parsed === null) {
      continue;
    }

    const eventsRaw = resource.Properties?.Events;
    const events =
      eventsRaw !== null &&
      typeof eventsRaw === "object" &&
      !Array.isArray(eventsRaw)
        ? (eventsRaw as Record<string, unknown>)
        : {};
    const { httpRoutes, nonHttpEvents } = classifyEvents(events);

    out.push({
      logicalId,
      handler: handlerRaw,
      modulePath: parsed.modulePath,
      exportName: parsed.exportName,
      codeUri: handlerFolder(resource),
      ...(isCodeElsewhere(handlerRaw, resource) ? { codeElsewhere: true } : {}),
      ...(runtime !== undefined ? { runtime } : {}),
      httpRoutes,
      nonHttpEvents,
    });
  }

  return out;
}
