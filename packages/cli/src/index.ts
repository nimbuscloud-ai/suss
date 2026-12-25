// The package's public exports. The `suss` executable has its own entry
// point, so importing this module runs nothing.

// The counts and the confidence every surface shows, for the MCP server
// and the plugin, which reach the checker through this package.
export {
  boundaryKeyOf,
  type CallFacts,
  confidenceOf,
  countCompared,
  countFindings,
  type FunctionKey,
  functionOf,
  readCallFacts,
} from "@suss/checker";
export {
  earliestFileTime,
  liveRecordFor,
  makeIgnoredDirectory,
} from "@suss/extractor";

export {
  type AskOptions,
  answerQuestion,
  ask,
  preloadForQuestion,
} from "./ask.js";
export { setCacheDir, takeCacheDirFlag } from "./cacheDirFlag.js";
export {
  check,
  checkDir,
  checkDirectory,
  findingInOneLine,
  reportedGroups,
} from "./check.js";
export { type CheckAtOptions, type CheckAtResult, checkAt } from "./checkAt.js";
export {
  type BaseRead,
  type BaseRevision,
  forgetBaseReads,
  readBase,
} from "./checkBase.js";
export {
  CHECK_EXIT_CODES,
  type CheckOutcome,
  emptyProjectFinding,
  exitCodeOf,
} from "./checkOutcome.js";
export {
  type ConfidenceFilter,
  parseConfidenceFlag,
} from "./confidenceFilter.js";
export { contract } from "./contract.js";
export { type CorroborateOptions, corroborateSummary } from "./corroborate.js";
export {
  type CorroborateCommandOptions,
  type CorroborateResult,
  corroborate,
} from "./corroborateCommand.js";
export { testFilesListedIn } from "./coveringTests.js";
export { extract, extractToOutput } from "./extract.js";
export { feedbackCommand } from "./feedback/feedbackCommand.js";
export {
  type DraftSection,
  FEEDBACK_KINDS,
  type Feedback,
  type FeedbackFacts,
  type FeedbackKind,
  type FilledField,
  feedbackAfterFindings,
  feedbackFor,
  parseFeedbackKind,
} from "./feedback/feedbackFor.js";
export { renderFeedback } from "./feedback/feedbackText.js";
export {
  type KnownLibraries,
  loadKnownLibraries,
} from "./feedback/knownLibraries.js";
export {
  type InteractiveInitOptions,
  initInteractive,
} from "./initInteractive.js";
export {
  inspect,
  inspectDiff,
  inspectDir,
  readSummariesFromDir,
} from "./inspect.js";
export {
  type ChangedLine,
  type ChangeVerdict,
  type CheckedChange,
  checkIntent,
  type ExplainedLines,
  type IntentCheckResult,
  quotedIn,
  type ReadingPair,
  type UnaskedChange,
  type WrapperLine,
} from "./intentCheck.js";
export {
  type IntentCheckCommandOptions,
  intentCheckCommand,
  readPrompts,
  renderIntentCheck,
} from "./intentCheckCommand.js";
export {
  type DraftedIntent,
  type IntentDraftOptions,
  type IntentDraftResult,
  intentDraft,
  intentDraftResult,
  type UndraftedBoundary,
} from "./intentDraftCommand.js";
export {
  changeTransitions,
  type IntentKeepOptions,
  intentKeep,
  type KeepResult,
  type KeptDocument,
  type KeptTransition,
  keptDocuments,
} from "./intentKeep.js";
export {
  type IntentOutcomeListing,
  type IntentOutcomeRow,
  type IntentOutcomesCommandOptions,
  type IntentOutcomesOptions,
  intentOutcomes,
  intentOutcomesCommand,
} from "./intentOutcomes.js";
export { KeptAdapters } from "./keptAdapters.js";
export { LANGUAGES, type Language } from "./language.js";
export {
  type LoadedSummaries,
  loadedSummaries,
} from "./loadedSummaries.js";
export { type NotReadLine, notReadLines } from "./notRead.js";
export {
  type ContractEntry,
  type ExtractEntry,
  PROJECT_FILE,
  type ProjectFile,
  readProjectFile,
} from "./projectFile.js";
export {
  clearEarlierReads,
  commandFor,
  type DeclaredReads,
  declaredReads,
  type ProjectReadReport,
  type ReadEntry,
  readProjectInto,
  whereReadsCameFrom,
} from "./projectRead.js";
export { runCheck, runCli, USAGE } from "./run.js";
export {
  draftYaml,
  type StubDraftOptions,
  type StubDraftResult,
  stubDraft,
  stubDraftResult,
} from "./stubDraftCommand.js";
export { loadStubs, type StubFile, stubOverlayOf } from "./stubs.js";
export { unreadRecordIn } from "./summaryFolder.js";
export { PROJECT_NOTE } from "./unreadNotes.js";

export type { Answer, AnswerJson, QuestionShape } from "./ask.js";
export type {
  AcceptingRule,
  CheckDirOptions,
  CheckOptions,
  CheckResult,
  FailOn,
  GroupMark,
  GroupRule,
  ReportedGroup,
} from "./check.js";
export type { ContractOptions, ContractSource } from "./contract.js";
export type { ExtractOptions } from "./extract.js";
export type { DiffOptions, DirOptions, InspectOptions } from "./inspect.js";
export type {
  ResolvedTarget,
  TargetKind,
  TargetResolution,
} from "./target.js";
