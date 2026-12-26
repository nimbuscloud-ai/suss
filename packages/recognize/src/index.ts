// @suss/recognize: write a pack as data, and let any adapter run it.

export {
  callbackCalls,
  callbackPositions,
  callbacks,
} from "./callbacks.js";
export { callCaseRuns, caseAt, sharedGroupsWritten } from "./caseCalls.js";
export {
  association,
  callback,
  classBody,
  declareClassBodies,
  declareClassBody,
  definesMethod,
} from "./classBody.js";
export { callbackHandedOver, compile } from "./compile.js";
export { readSpellingsOf, siteReadOf } from "./compileReads.js";
export {
  environmentPartsUnder,
  joinedPath,
  leftAloneBy,
  methodsReadBy,
  receiverFrom,
} from "./compileRequests.js";
export { configuredSends } from "./configuredSends.js";
export { discoverDeclared, discoverEntryObject } from "./discovery.js";
export { EnvironmentReads } from "./environmentFilledIn.js";
export { examplesMissing, runExamples } from "./example.js";
export { filledInByCallers, readsFilledIn } from "./filledIn.js";
export { httpRequests, verbs } from "./httpRequests.js";
export { messageReceives } from "./messageReceives.js";
export { messageSends } from "./messageSends.js";
export {
  allOf,
  anyOf,
  constructedFrom,
  declaredBy,
  global,
  handedBy,
  handedIn,
  imported,
  inherits,
  namesCalled,
  opsIn,
  readIn,
  readOff,
  returnedBy,
  rubyConstants,
  spelled,
  typed,
} from "./ops.js";
export {
  declarationsIn,
  describeDiscovery,
  pack,
  requestRecognizersOf,
  subUnitsOf,
} from "./pack.js";
export { renderedProps } from "./renderedProps.js";
export { RoutesRun } from "./routesRun.js";
export {
  composeAppRoutes,
  composeRoutes,
  joinedTablePath,
  pickedFrom,
  rowRoutes,
} from "./routeTable.js";
export { runtimeReads } from "./runtimeReads.js";
export { schemaReads } from "./schemaReads.js";
export { slotsDeclared } from "./slots.js";
export { sqlStatements } from "./sqlStatements.js";
export { storageCalls } from "./storage.js";
export { streamWrites } from "./streamWrites.js";
export {
  caseRuns,
  collectsFile,
  decoratorIsFrom,
  discoverTestCases,
  isRunnerCall,
  mockRead,
} from "./testCases.js";
export { unitInvokes } from "./unitInvokes.js";

// A declared pack imports its whole surface from here, including the
// type the adapters load it as.
export type {
  ClassBodyDeclaration,
  DeclaredMatch,
  EntryMember,
  EntryObject,
  EntryObjectMatch,
  HelperDeclarations,
  HelperSink,
  HelperValue,
  PackDeclarations,
  PatternPack,
  ProjectHelper,
  ProjectHelpers,
} from "@suss/extractor";
export type {
  CallbackCallInfo,
  Callbacks,
  CallbacksSpec,
} from "./callbacks.js";
export type { CaseRunsWith, SharedGroupsWritten } from "./caseCalls.js";
export type {
  AccessKind,
  AccessPathLink,
  ArgumentBody,
  ArgumentItemsLeaf,
  ArgumentPart,
  ArgumentPick,
  ArgumentPosition,
  ArgumentsFrom,
  BaseJoin,
  BaseUrlLink,
  BuiltRequestDeclaration,
  CallbackAnyArgument,
  CallbackArgument,
  CallbackBlock,
  CallbackMethod,
  CallbackPick,
  CallbackProperty,
  CalleeLeaf,
  CalleeSpelling,
  CallStep,
  CallsLink,
  CallsReached,
  Chain,
  ChainedEnd,
  ChannelPart,
  ClaimInputs,
  ClaimMetadata,
  ClaimMetadataLeaf,
  ClaimsEnding,
  ClassContainer,
  ClassNaming,
  ClassPick,
  ClassSource,
  ColumnsPick,
  ConditionsPick,
  ConfigEntry,
  ContainerArgument,
  ContainerClass,
  ContainerLink,
  ContainerMember,
  ContainerRule,
  ContainersLink,
  CountLeaf,
  DeclaredSlots,
  DefaultedWhenLink,
  Deployment,
  ElementNamePart,
  Ending,
  EntriesBy,
  EntriesLink,
  EntryMeaning,
  Envelope,
  EnvelopeStep,
  FallbackPick,
  FieldsReadPick,
  FromReceiver,
  FunctionsLink,
  GetterMeaning,
  GettersLink,
  HostFirst,
  HttpRequestEnding,
  InputLink,
  InputRule,
  InterpolatesLink,
  KeysOfPick,
  KeywordArguments,
  KeywordsOfPick,
  KindAsAsked,
  Link,
  LinkFunction,
  ManyAsTheInput,
  ManyIn,
  MatchStart,
  MessageLocation,
  MessageReceiveEnding,
  MessageSendEnding,
  MessageSendMethod,
  MetadataEntry,
  MethodMeaning,
  MethodsLink,
  MissingEntry,
  NamePick,
  NamesStated,
  Naming,
  NoEntry,
  OffLink,
  OneArgument,
  OneMessage,
  OutermostLink,
  ParameterPick,
  ParentLeaf,
  PassedEnd,
  ProjectSystem,
  PropertyPart,
  ReceiverValue,
  RelatedAccess,
  RelationsLink,
  RenderedPropsLink,
  RequestDeclaration,
  RequestEnd,
  RequestMethod,
  RequestPart,
  RuntimeReadEnding,
  ScheduleEnding,
  ScheduleUnread,
  SchemaParse,
  ScopeLink,
  SelectorParamPick,
  SentAsNamed,
  SentAsObject,
  SentFromArgument,
  SlotsLink,
  SqlEnding,
  SqlMethod,
  StartLink,
  StatedInputs,
  StatedRule,
  StorageEnding,
  StorageMethod,
  StorageSystem,
  StreamWriteEnding,
  StreamWriteMethod,
  SubjectLink,
  SubUnitNamePart,
  TextLeaf,
  TheCall,
  ThroughHelpersLink,
  ToArgument,
  ToBuilder,
  ToChained,
  ToChainStart,
  ToMember,
  ToPassedTo,
  ToReceiver,
  UnitInvokeEnding,
  UnitInvokeMethod,
  UnitWhenInPlaceLink,
  UnitWhenNamedInParentLink,
  UrlArgument,
  WholeMessage,
  WriteMeaning,
  WritesLink,
} from "./chain.js";
export type { AssociationTarget, ClassDeclaration } from "./classBody.js";
export type { CompileOptions } from "./compile.js";
export type { ReadSpellings, SiteRead } from "./compileReads.js";
export type { ConfiguredCallSpec } from "./configuredSends.js";
export type {
  DeclaredUnit,
  DecoratedBy,
  NamedBy,
  RunsFound,
} from "./discovery.js";
export type { EnvironmentSource } from "./environmentFilledIn.js";
export type { RanExample, RunOverCode } from "./example.js";
export type {
  Blank,
  CallerSource,
  ChainEnd,
  FilledIn,
  FoundByCallers,
} from "./filledIn.js";
export type {
  BaseUrlPick,
  HttpRequests,
  HttpRequestsSpec,
} from "./httpRequests.js";
export type {
  MessageReceives,
  MessageReceivesSpec,
} from "./messageReceives.js";
export type { MessageSends, MessageSendsSpec } from "./messageSends.js";
export type {
  AllOf,
  AnyOf,
  CallOps,
  CallsAndOptions,
  ClassOps,
  ConstructedFrom,
  Declaration,
  DeclaredBy,
  Decoded,
  ElementOps,
  FilledRead,
  Global,
  HandedBy,
  HandedIn,
  Imported,
  Inheriting,
  Inherits,
  OpsCarrier,
  ReadOff,
  ReadOps,
  ReadOpsCarrier,
  ReceiverOrigin,
  ReturnedBy,
  RuntimeObject,
  Spelled,
  Typed,
  UnsettledName,
  ValueEntry,
  ValueOps,
  ValueRead,
} from "./ops.js";
export type { Match, PackSpec } from "./pack.js";
export type { ClaimSpec, RenderedProps } from "./renderedProps.js";
export type { RouteFunctions } from "./routesRun.js";
export type {
  BaseRole,
  BuildsLink,
  BuildsRole,
  CarrierRule,
  ChildrenIn,
  DefaultsRole,
  EntryPick,
  EntrySource,
  ExpandsRole,
  ExpansionRow,
  FragmentRole,
  HandlersRole,
  IncludeRole,
  MountRole,
  ReceiverUnread,
  ReplayRole,
  RootRule,
  RouteGap,
  RouteOutcome,
  RouteRole,
  RouteSet,
  RouteSources,
  RouteTableDeclaration,
  RouteUnread,
  ScopesRole,
  ServesRole,
  TableOwner,
  TableRoute,
  WrapsRole,
} from "./routeTable.js";
export type {
  ReadMeaning,
  RuntimeReads,
  RuntimeReadsSpec,
} from "./runtimeReads.js";
export type { SchemaReads, SchemaReadsSpec } from "./schemaReads.js";
export type { SlotColumns } from "./slots.js";
export type { SqlStatements, SqlStatementsSpec } from "./sqlStatements.js";
export type {
  AboutOptions,
  MemberContainer,
  StorageCalls,
  StorageCallsOptions,
  StorageCallsSpec,
} from "./storage.js";
export type { StreamWrites, StreamWritesSpec } from "./streamWrites.js";
export type {
  CaseReading,
  CaseRun,
  CaseTitle,
  FoundCase,
  FoundMock,
  MockRead,
  SharedGroupInclude,
  SharedGroups,
} from "./testCases.js";
export type { UnitInvokes, UnitInvokesSpec } from "./unitInvokes.js";
