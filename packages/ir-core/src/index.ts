/**
 * @suss/ir-core: primitives shared across suss IRs.
 *
 * The zod schemas are the source of truth, and the types are derived
 * from them. Each boundary protocol defines its schema and its pairing
 * behavior together in one module. The boundary-binding constructors
 * are here too, so any package that produces an IR object, such as a
 * pattern pack or a contract reader, can build a binding without
 * depending on a specific IR.
 */

import { GraphqlOperationSemanticsSchema } from "./semantics/graphqlOperation.js";

import type { z } from "zod";
import type {
  BoundaryBindingSchema,
  ConfidenceInfoSchema,
  ConfidenceLevelSchema,
  ConfidenceSourceSchema,
  CorroborationSchema,
  SourceLocationSchema,
} from "./schemas.js";
import type { MessageBusTechnology } from "./semantics/messageBus.js";
import type { RpcTransport } from "./semantics/rpc.js";

export {
  type BusIdentityKey,
  busIdentityKey,
  type FnIdentityKey,
  fnIdentityKey,
  foldedRpcName,
  type GqlIdentityKey,
  gqlIdentityKey,
  type IoIdentityKey,
  ioIdentityKey,
  type MetricIdentityKey,
  metricIdentityKey,
  type RpcIdentityKey,
  rpcIdentityKey,
  type UnitIdentityKey,
  unitIdentityKey,
} from "./identityKeys.js";
export { LANGUAGE_LABEL, languageLabel } from "./languages.js";
export { ownValue, setOwnValue } from "./ownValues.js";
export { ADAPTER_SIDES, EVERY_PACK_SIDE, packSides } from "./packSides.js";
export {
  BoundaryBindingSchema,
  ConfidenceInfoSchema,
  ConfidenceLevelSchema,
  ConfidenceSourceSchema,
  CorroborationSchema,
  DeployableUnitSchema,
  MAX_SHAPE_DEPTH,
  SourceLocationSchema,
  TypeShapeSchema,
  typeDefinitionKey,
  withChildShapes,
  withDefinitionsInlined,
} from "./schemas.js";
export {
  FunctionCallSemanticsSchema,
  isModuleName,
} from "./semantics/functionCall.js";
export { GraphqlOperationSemanticsSchema } from "./semantics/graphqlOperation.js";
export { GraphqlResolverSemanticsSchema } from "./semantics/graphqlResolver.js";
export { IoSemanticsSchema } from "./semantics/io.js";
export {
  MESSAGE_BUS_TRAITS,
  MessageBusSemanticsSchema,
} from "./semantics/messageBus.js";
export { MetricSemanticsSchema } from "./semantics/metric.js";
export { SemanticsSchema } from "./semantics/registry.js";
export { RestSemanticsSchema } from "./semantics/rest.js";
export {
  RPC_TRANSPORTS,
  RpcSemanticsSchema,
  rpcNamesMeet,
} from "./semantics/rpc.js";
export { RuntimeConfigSemanticsSchema } from "./semantics/runtimeConfig.js";
export {
  EVERY_FIELD,
  StorageSemanticsSchema,
  storageContainerLabel,
  storageLabel,
  storageSystemLabel,
} from "./semantics/storage.js";
export { UnitInvocationSemanticsSchema } from "./semantics/unitInvocation.js";
export { semconvAttributes } from "./semconv.js";

export type {
  Ecosystem,
  PackConfiguration,
  PackDeclaration,
  PackLanguage,
  ProjectValues,
} from "./packDeclaration.js";
export type { PackSide } from "./packSides.js";
export type {
  BoundaryBehavior,
  BoundarySemanticsDefinition,
  SemconvAttribute,
  SemconvMapping,
} from "./semantics/definition.js";

// ---------------------------------------------------------------------------
// Derived types
// ---------------------------------------------------------------------------

export type ConfidenceSource = z.infer<typeof ConfidenceSourceSchema>;
export type ConfidenceLevel = z.infer<typeof ConfidenceLevelSchema>;
export type ConfidenceInfo = z.infer<typeof ConfidenceInfoSchema>;
export type Corroboration = z.infer<typeof CorroborationSchema>;
export type SourceLocation = z.infer<typeof SourceLocationSchema>;
export type BoundaryBinding = z.infer<typeof BoundaryBindingSchema>;

export { ecsContainerInstanceName } from "./deployableUnit.js";

import type { DeployableUnit } from "./deployableUnit.js";

export type { DeployableUnit } from "./deployableUnit.js";
// TypeShape is hand-written, so other packages' declaration files refer
// to it by name and do not inline the recursive union.
export type { TypeShape } from "./schemas.js";
export type { FunctionCallSemantics } from "./semantics/functionCall.js";
export type { GraphqlOperationSemantics } from "./semantics/graphqlOperation.js";
export type { GraphqlResolverSemantics } from "./semantics/graphqlResolver.js";
export type { IoSemantics } from "./semantics/io.js";
export type {
  MessageBusSemantics,
  MessageBusTechnology,
} from "./semantics/messageBus.js";
export type { MetricSemantics } from "./semantics/metric.js";
export type { Semantics } from "./semantics/registry.js";
export type { RestSemantics } from "./semantics/rest.js";
export type { RpcSemantics, RpcTransport } from "./semantics/rpc.js";
export type { RuntimeConfigSemantics } from "./semantics/runtimeConfig.js";
export type { StorageSemantics } from "./semantics/storage.js";
export type { UnitInvocationSemantics } from "./semantics/unitInvocation.js";

// ---------------------------------------------------------------------------
// Shared comparison primitives
// ---------------------------------------------------------------------------

// The behavioral and intent checkers both use these and must agree on
// them, so they are defined once here. `normalizeRuleBoundary` is
// exported with the suppressions below.
export {
  agreementLabel,
  bindingIs,
  boundaryKey,
  boundaryLabel,
  bucketsMeet,
  canPair,
  consumedAs,
  displayLabel,
  exchangesHttpResponses,
  findingsAreReadsByName,
  groundBinding,
  groundedPairingKey,
  hostAllowsLiteralToMeetParameter,
  isCatchAllBinding,
  isUnsettledJob,
  labelWithDetail,
  leavesTheProcess,
  namedBinding,
  nameReference,
  operationKey,
  pairingKey,
  pairRank,
  reportsUnpairedItself,
  semanticsAgree,
  servesRequest,
  spansBuckets,
  statedHost,
  unreadAgreementBinding,
  unsettledHostReason,
  withinScope,
  withoutOpenName,
  withoutOwnHost,
  withRewrittenPaths,
} from "./boundaryKey.js";
export {
  type BoundaryName,
  boundaryNameString,
  fixedTextLength,
  hasNameHole,
  type NamePart,
  nameMightBe,
  namePatternFromSub,
  namePatternKey,
  namesAgree,
  namesNothing,
  parseBoundaryName,
  patternFilledIn,
  patternHole,
  type Reference,
  referenceFromName,
  referenceName,
  referenceOf,
  referencesInPattern,
} from "./boundaryName.js";
export {
  bindingTokens,
  namesBoundary,
  namesBoundaryExactly,
  resourceNameIn,
  spelledInFull,
  spellingTokens,
} from "./boundarySpelling.js";
export {
  busesAgree,
  type Channel,
  channelsPair,
  formatChannel,
  type ParsedChannel,
  parseChannel,
} from "./channel.js";
export {
  codeScopePath,
  fileInCodeScope,
  type ParsedHandler,
  parseHandler,
} from "./codeScope.js";
export { type Deployment, NOTHING_DEPLOYED } from "./deployment.js";
export { type DispatchTable, dispatchByType } from "./dispatch.js";
export { LANGUAGE_READ_ENV_VARS } from "./languageEnvVars.js";
export {
  PLATFORM_INJECTED_ENV_VARS,
  PLATFORM_READ_ENV_VARS,
  WRAPPER_SCRIPT_ENV_VAR,
} from "./platformEnvVars.js";
export {
  type EffectRelation,
  EffectRelationSchema,
  type Relation,
  RelationSchema,
} from "./relation.js";
export {
  compareRanks,
  type HoleRange,
  isCatchAll,
  rangedHole,
  setPiece,
} from "./semantics/pathPattern.js";
export {
  methodsAgree,
  normalizePath,
  opensWithBase,
  pathAfterBase,
  pathShape,
  pathsEndingIn,
  pathsUnder,
  routeOf,
  routePathAdmits,
  routePathsMeet,
  UNREAD_METHOD_LABEL,
  withOptionalFormat,
} from "./semantics/rest.js";
export {
  pathsForAnyValueOf,
  unreadPastBase,
} from "./semantics/unreadPathPart.js";
export {
  applySuppressionsToFindings,
  countsForThreshold,
  type FindingSuppression,
  normalizeRuleBoundary,
  ruleBoundaryMatchesKey,
  type SuppressableSeverity,
  type SuppressibleFinding,
  type SuppressionFile,
  SuppressionFileSchema,
  type SuppressionRule,
  SuppressionRuleSchema,
  validateRule,
} from "./suppressions.js";
export { TEST_TITLE_SEPARATOR, testUnitName } from "./testName.js";
export {
  bodyShapesMatch,
  compareBodyShapes,
  type MatchResult,
  type ShapeComparison,
  type ShapeDifference,
} from "./typeShapeMatch.js";
export {
  hostCanBeOwn,
  isLoopbackHost,
  originHost,
  pathAfterOrigin,
  statesAnOrigin,
} from "./urlPath.js";

export type { FieldReading } from "./fieldReading.js";

// ---------------------------------------------------------------------------
// Boundary binding constructors
// ---------------------------------------------------------------------------

// A `{ transport, semantics, recognition }` literal is allowed too, but
// it has to follow the rules these constructors enforce.

/**
 * The identity part when the source gives one, or null when it does
 * not. An empty string throws, so a pack that means "unnamed" has to
 * pass null, and the error points at the call that got it wrong.
 */
function namedOrNull(value: string | null, field: string): string | null {
  if (value === "") {
    throw new Error(
      `${field} is an empty string; write null when the source does not name it`,
    );
  }
  return value;
}

/**
 * Build a REST-semantics binding. `method` and `path` are null when the
 * source does not specify them. `"*"` is the method wildcard, for a
 * handler that responds to every method. When pairing, null means
 * unspecified and matches nothing, and `"*"` matches every concrete method.
 */
export function restBinding(opts: {
  transport: string;
  method: string | null;
  path: string | null;
  recognition: string;
  declaredResponses?: number[];
  /** The host of an absolute URL a client calls; see `RestSemantics`. */
  host?: string | undefined;
  /** True for a route also served with `.{format}` after its path. */
  optionalFormat?: boolean;
}): BoundaryBinding {
  const method = namedOrNull(opts.method, "rest method");
  return {
    transport: opts.transport,
    semantics: {
      name: "rest",
      method: method === null ? null : method.toUpperCase(),
      path: namedOrNull(opts.path, "rest path"),
      ...(opts.declaredResponses !== undefined
        ? { declaredResponses: opts.declaredResponses }
        : {}),
      ...(opts.host !== undefined && opts.host !== ""
        ? { host: opts.host }
        : {}),
      ...(opts.optionalFormat === true ? { optionalFormat: true } : {}),
    },
    recognition: opts.recognition,
  };
}

/**
 * Build a function-call-semantics binding, for an in-process boundary
 * such as a React component or an exported TypeScript function.
 */
export function functionCallBinding(opts: {
  transport: string;
  recognition: string;
  module?: string;
  exportName?: string;
  package?: string;
  exportPath?: string[];
}): BoundaryBinding {
  return {
    transport: opts.transport,
    semantics: {
      name: "function-call",
      ...(opts.module !== undefined ? { module: opts.module } : {}),
      ...(opts.exportName !== undefined ? { exportName: opts.exportName } : {}),
      ...(opts.package !== undefined ? { package: opts.package } : {}),
      ...(opts.exportPath !== undefined ? { exportPath: opts.exportPath } : {}),
    },
    recognition: opts.recognition,
  };
}

/**
 * Build a function-call binding that identifies a public package export,
 * which is the provider side of a library boundary. Transport defaults
 * to `"in-process"`, which is how a TypeScript library is usually used.
 */
export function packageExportBinding(opts: {
  transport?: string;
  recognition: string;
  packageName: string;
  exportPath: string[];
}): BoundaryBinding {
  return functionCallBinding({
    transport: opts.transport ?? "in-process",
    recognition: opts.recognition,
    package: opts.packageName,
    exportPath: opts.exportPath,
  });
}

/**
 * Build a function-call binding for a public export of one of the
 * modules a project lists in `suss.json`. Its key is
 * `fn:<module>::<exportName>`, so an intent document or a PRD scenario
 * can point at it by the module's name.
 */
export function moduleExportBinding(opts: {
  recognition: string;
  module: string;
  exportName: string;
}): BoundaryBinding {
  return functionCallBinding({
    transport: "in-process",
    recognition: opts.recognition,
    module: opts.module,
    exportName: opts.exportName,
  });
}

/**
 * Build a graphql-resolver-semantics binding. Transport varies by
 * deployment: `"http"` for Apollo Server, `"aws-https"` for AppSync.
 */
export function graphqlResolverBinding(opts: {
  transport: string;
  recognition: string;
  /** Null when the source never says which type the resolver attaches to. */
  typeName: string | null;
  fieldName: string;
}): BoundaryBinding {
  return {
    transport: opts.transport,
    semantics: {
      name: "graphql-resolver",
      typeName: namedOrNull(opts.typeName, "resolver typeName"),
      fieldName: opts.fieldName,
    },
    recognition: opts.recognition,
  };
}

/**
 * Build a graphql-operation-semantics binding, which is the consumer side
 * of a GraphQL boundary. Anonymous operations leave `operationName` unset.
 */
export function graphqlOperationBinding(opts: {
  transport: string;
  recognition: string;
  operationType: "query" | "mutation" | "subscription";
  operationName?: string;
}): BoundaryBinding {
  return {
    transport: opts.transport,
    semantics: {
      name: "graphql-operation",
      operationType: opts.operationType,
      ...(opts.operationName !== undefined
        ? { operationName: opts.operationName }
        : {}),
    },
    recognition: opts.recognition,
  };
}

/**
 * Whether a binding is the consumer side of a GraphQL boundary, checked
 * against the protocol's own schema so callers do not compare the
 * semantics tag by hand.
 */
export function isGraphqlOperationBinding(
  binding: BoundaryBinding | null | undefined,
): boolean {
  return (
    binding != null &&
    GraphqlOperationSemanticsSchema.safeParse(binding.semantics).success
  );
}

/**
 * Build a runtime-config binding, for the environment variables a
 * deployed unit starts with. Transport is `"os"` because the operating
 * system passes environment variables to the process at startup,
 * whatever platform deployed it.
 *
 * A provider passes its deployment target and instance name. A
 * recognizer at a read in the code leaves both out, since the code does
 * not say which deployment runs it.
 */
export function runtimeConfigBinding(opts: {
  recognition: string;
  deploymentTarget?: DeployableUnit["deploymentTarget"];
  instanceName?: string;
}): BoundaryBinding {
  return {
    transport: "os",
    semantics: {
      name: "runtime-config",
      ...(opts.deploymentTarget === undefined
        ? {}
        : { deploymentTarget: opts.deploymentTarget }),
      ...(opts.instanceName === undefined
        ? {}
        : { instanceName: opts.instanceName }),
    },
    recognition: opts.recognition,
  };
}

/**
 * Build a unit-invocation binding, the boundary between a deployed unit
 * and whatever calls it by name. Transport is `"invoke"` because the
 * call goes through the platform's own invoke API whichever cloud runs
 * the unit.
 */
export function unitInvocationBinding(opts: {
  recognition: string;
  deploymentTarget: DeployableUnit["deploymentTarget"];
  /** Null when this source does not say which unit it invokes. */
  instanceName: string | null;
}): BoundaryBinding {
  return {
    transport: "invoke",
    semantics: {
      name: "unit-invocation",
      deploymentTarget: opts.deploymentTarget,
      instanceName: namedOrNull(opts.instanceName, "invoked unit"),
    },
    recognition: opts.recognition,
  };
}

/**
 * Build a storage binding, which describes a store in terms both a
 * schema reader and a call site can write. `transport` defaults to the
 * storage system's name, which suits a database whose product and wire
 * protocol share a name. A store reached through an SDK passes its wire
 * protocol. With no storage system either, the transport is `"storage"`.
 */
export function storageBinding(opts: {
  recognition: string;
  /** Null when the source states an engine this reader could not settle. */
  storageSystem: string | null;
  transport?: string;
  scope: string;
  /** Null when the source gives a container this reader could not settle. */
  container: string | null;
  /** A secondary index or alias, or null for the container's own primary key. */
  accessPath?: string | null;
}): BoundaryBinding {
  return {
    transport: opts.transport ?? opts.storageSystem ?? "storage",
    semantics: {
      name: "storage",
      storageSystem: opts.storageSystem,
      scope: opts.scope,
      container: namedOrNull(opts.container, "storage container"),
      accessPath: opts.accessPath ?? null,
    },
    recognition: opts.recognition,
  };
}

/**
 * Build a message-bus binding, the boundary between a producer that
 * sends discrete messages and the consumer(s) that receive them.
 */
export function messageBusBinding(opts: {
  recognition: string;
  messageBus: MessageBusTechnology;
  /** Null when this source does not say which channel. */
  channel: string | null;
}): BoundaryBinding {
  return {
    transport: opts.messageBus,
    semantics: {
      name: "message-bus",
      messageBus: opts.messageBus,
      channel: namedOrNull(opts.channel, "message-bus channel"),
    },
    recognition: opts.recognition,
  };
}

/**
 * Build a metric binding, the boundary between whatever declares a
 * named series of measurements and whatever reads it back by that name.
 */
export function metricBinding(opts: {
  recognition: string;
  metricSystem: string;
  /** Null when this source states a metric it could not name. */
  metricType: string | null;
}): BoundaryBinding {
  return {
    transport: opts.metricSystem,
    semantics: {
      name: "metric",
      metricSystem: opts.metricSystem,
      metricType: namedOrNull(opts.metricType, "metric type"),
    },
    recognition: opts.recognition,
  };
}

/**
 * Build an rpc binding, for a method a server implements, a client calls
 * or a `.proto` declares. The transport is the wire the library speaks,
 * which stays out of pairing.
 */
export function rpcBinding(opts: {
  transport: RpcTransport;
  recognition: string;
  /** Null when the source never says the proto package. */
  package: string | null;
  /** Null when the source never says which service. */
  service: string | null;
  /** The method as the `.proto` spells it when known, else as the code spells it. */
  method: string | null;
}): BoundaryBinding {
  return {
    transport: opts.transport,
    semantics: {
      name: "rpc",
      package: namedOrNull(opts.package, "rpc package"),
      service: namedOrNull(opts.service, "rpc service"),
      method: namedOrNull(opts.method, "rpc method"),
    },
    recognition: opts.recognition,
  };
}

/**
 * Build an io binding, for a write to one of the process's own streams.
 * The transport is `"in-process"` because the write is a call the
 * program makes, and the runtime moves the bytes on from there.
 */
export function ioBinding(opts: {
  recognition: string;
  /** Null when this source does not say which stream. */
  target: string | null;
}): BoundaryBinding {
  return {
    transport: "in-process",
    semantics: { name: "io", target: namedOrNull(opts.target, "io target") },
    recognition: opts.recognition,
  };
}
