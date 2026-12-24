// graphqlImperativeCall.ts: discover imperative GraphQL calls
// (`apolloClient.query({ query: gql\`...\` })`,
// `apolloClient.mutate({ mutation: ... })`). Method-driven operation
// type wins when the gql header is anonymous.

import { Node, type SourceFile } from "ts-morph";

import { propertyWrittenAs } from "../walk/propertyName.js";
import { callerNameOf, NO_NAME } from "../walk/writtenName.js";
import { clientReceiverCheckFor } from "./clientCall.js";
import {
  enclosingFunctionRoot,
  type GraphqlOperationType,
  operationInfoFromResolution,
} from "./graphqlShared.js";
import {
  documentBehindWrapper,
  expandDocumentParameterCallers,
} from "./graphqlWrapper.js";
import { propertyValueOf } from "./resolveValue.js";

import type { DiscoveryPattern } from "@suss/extractor";
import type { ResolutionStore } from "../facts/store.js";
import type { DiscoveredUnit } from "./shared.js";

export function discoverGraphqlImperativeCalls(
  sourceFile: SourceFile,
  match: Extract<DiscoveryPattern["match"], { type: "graphqlImperativeCall" }>,
  kind: string,
  resolution?: ResolutionStore,
): DiscoveredUnit[] {
  // The gate is on the receiver rather than on the file's imports. A
  // file that imports the library can still contain an unrelated
  // object with a `.query()` method, a query builder or a repository,
  // and a boundary claimed for one of those pairs against a GraphQL
  // server the code never calls.
  const isTheClient = clientReceiverCheckFor(sourceFile, match, resolution);

  const methodSpec = new Map<
    string,
    {
      documentKey: string;
      operationType: GraphqlOperationType;
    }
  >();
  for (const method of match.methods) {
    methodSpec.set(method.methodName, {
      documentKey: method.documentKey,
      operationType: method.operationType,
    });
  }

  const results: DiscoveredUnit[] = [];
  sourceFile.forEachDescendant((node) => {
    if (!Node.isCallExpression(node)) {
      return;
    }
    const callee = node.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) {
      return;
    }
    const methodName = callee.getName();
    const spec = methodSpec.get(methodName);
    if (spec === undefined) {
      return;
    }
    if (!isTheClient(callee.getExpression())) {
      return;
    }
    const args = node.getArguments();
    if (args.length === 0 || !Node.isObjectLiteralExpression(args[0])) {
      return;
    }
    const config = args[0];
    const docProp = propertyWrittenAs(config, spec.documentKey);
    if (docProp === undefined) {
      return;
    }
    const docValue = propertyValueOf(docProp);
    if (docValue === null) {
      return;
    }
    // A project function that passes its own parameter here is one
    // operation per caller, the same as a wrapped hook.
    const expansion =
      resolution === undefined
        ? null
        : expandDocumentParameterCallers(docValue, node, {
            kind,
            operationType: spec.operationType,
            methodName,
            store: resolution,
            client: "receiver",
          });
    if (expansion !== null) {
      results.push(...expansion.units);
      if (expansion.unfollowedReason === null) {
        return;
      }
    }
    const document = documentBehindWrapper(
      docValue,
      resolution,
      expansion?.unfollowedReason ?? undefined,
    );
    // Method-driven operation type wins when the gql header is
    // anonymous: `client.mutate({ mutation: gql\`...\` })` is a
    // mutation regardless of whether the doc says `mutation` or just
    // `{ ... }`: and supplies the type when the document body isn't
    // statically readable at all.
    const operationInfo = operationInfoFromResolution(
      document,
      spec.operationType,
    );
    if (operationInfo === null) {
      return;
    }
    const enclosing = enclosingFunctionRoot(node);
    if (enclosing === null) {
      return;
    }
    const nameToken =
      operationInfo.operationName ??
      operationInfo.unresolved?.reference ??
      `<anon-${operationInfo.operationType}>`;
    results.push({
      func: enclosing,
      kind,
      name: `${callerNameOf(enclosing) ?? NO_NAME}.${nameToken}`,
      callSite: { callExpression: node, methodName },
      operationInfo,
      graphqlCall: { call: node, through: [], client: "receiver" },
    });
  });
  return results;
}
