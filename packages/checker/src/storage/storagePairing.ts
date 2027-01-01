/**
 * Pairs declared stores (Prisma models, Drizzle tables, SQL DDL,
 * template resources) with the `storage-access` effects in code, keyed
 * by (storageSystem, scope, container, accessPath). It reports a field
 * the code reads or writes that the contract does not declare, a
 * declared field nothing reads or writes, and a selector the container
 * does not key on.
 *
 * Before any access is claimed, one written under a relation, such as
 * the select inside a Prisma `include`, is moved to the container the
 * relation reaches. When two containers' names both cover what an
 * access reached, the more specific one takes it. The storage README
 * explains each rule.
 */

import path from "node:path";

import {
  dispatchByType,
  fixedTextLength,
  namesAgree,
  parseBoundaryName,
  parseDocumentLabel,
  readStorageContractMetadata,
  referenceFromName,
  referenceOf,
  summaryIdentifier,
} from "@suss/behavioral-ir";
import {
  EVERY_FIELD,
  nameMightBe,
  namePatternKey,
  storageContainerLabel,
  storageLabel,
  storageSystemLabel,
} from "@suss/ir-core";

import { markedLowForEach } from "../confidence.js";
import { makeSide } from "../coverage/responseMatch.js";
import {
  buildInteractionIndex,
  type InteractionIndex,
  type InteractionRecord,
  interactionsOf,
  providersOf,
} from "../interactions/dispatcher.js";
import { mostSpecificName } from "../pairing/mostSpecificName.js";
import {
  type GroundedName,
  type GroundedResource,
  type Grounding,
  groundReferences,
} from "./grounding.js";
import { enginesMatch, inSameStore, sameService } from "./sameStore.js";
import {
  accessesInDoubt,
  columnInDoubt,
  type StoreInDoubt,
  storesInDoubt,
  type UncheckedStore,
  uncheckedStore,
  uncheckedStores,
} from "./unreadStores.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  BoundaryName,
  Finding,
  FindingCause,
  Semantics,
  StorageContractMetadata,
  StorageSemantics,
} from "@suss/behavioral-ir";
import type { ComparedPair } from "../pairing/comparedPair.js";
import type { NameCandidate, NameChoice } from "../pairing/mostSpecificName.js";

export type StorageAccessRecord = InteractionRecord<"storage-access"> & {
  /** The effect's storage semantics, narrowed once for the claim loop. */
  semantics: StorageSemantics;
};

const ALL_FIELDS = EVERY_FIELD;

/**
 * Run the storage pairing pass over every summary in the set.
 * Provider summaries (schema-derived) pair against in-scope
 * code accesses; findings record the boundary the provider exposes
 * and the consumer summary the access lives in.
 */
export function checkStorage(
  summaries: BehavioralSummary[],
  index?: InteractionIndex,
  /** Where to record what this pass compared; see `ComparedPair`. */
  compared?: ComparedPair[],
  /** Where to record the accesses whose store suss couldn't read. */
  unchecked?: UncheckedStore[],
): Finding[] {
  const findings: Finding[] = [];
  const { containers, claimed, inDoubt } = storageOf(summaries, index);
  findings.push(...claimed.findings);
  unchecked?.push(...uncheckedStores(inDoubt));
  const inDoubtOf = accessesInDoubt(inDoubt);

  for (const container of containers) {
    const { summary: provider, binding, semantics, contract } = container;
    const declaredFields = new Set((contract.fields ?? []).map((f) => f.name));
    // Only a contract that declares every field an item has can call
    // a field it does not declare unknown.
    const fieldSetIsComplete = contract.fieldSet === "exhaustive";
    const inScope = claimed.byContainer.get(container) ?? [];

    for (const { access } of inScope) {
      compared?.push({
        key: keyOf(semantics),
        provider: summaryIdentifier(provider),
        consumer: summaryIdentifier(access.summary),
      });
    }

    const readNames = new Set<string>();
    const writtenNames = new Set<string>();
    let anyDefaultShapeRead = false;
    let anyUnknownWrite = false;

    for (const claimedAccess of inScope) {
      const { access } = claimedAccess;
      const doubt = onlyFitReason([claimedAccess]);
      const fields = access.effect.interaction.fields;
      const kind = access.effect.interaction.kind;
      const wildcards = fields.includes(ALL_FIELDS);

      // A read that states no fields asks for the whole item. An access
      // path that copies only some fields returns what it has without an
      // error, so the caller silently gets an item with fields missing.
      if (
        wildcards &&
        kind === "read" &&
        fieldSetIsComplete &&
        semantics.accessPath !== null
      ) {
        findings.push(
          markedLowForEach(makeWholeItemFinding(provider, binding, access), [
            doubt,
          ]),
        );
      }

      // A wildcard covers whatever the schema declares, so none of its
      // fields can be unknown.
      if (!wildcards && fieldSetIsComplete) {
        for (const field of fields) {
          if (declaredFields.has(field)) {
            continue;
          }
          findings.push(
            markedLowForEach(
              makeFieldUnknownFinding(provider, binding, access, field),
              [doubt],
            ),
          );
        }
      }

      // A query that picks items by something the container does not key
      // on fails at the store, so it is reported before it runs.
      for (const field of selectorBeyondKey(contract, access)) {
        findings.push(
          markedLowForEach(
            makeSelectorMismatchFinding(provider, binding, access, field),
            [doubt],
          ),
        );
      }

      // A column a query picks rows by is read to pick them, whether the
      // query then reads those rows or writes them.
      for (const field of access.effect.interaction.selector ?? []) {
        readNames.add(field);
      }

      if (kind === "read") {
        if (wildcards) {
          anyDefaultShapeRead = true;
        } else {
          for (const field of fields) {
            readNames.add(field);
          }
        }
      } else {
        if (wildcards) {
          // Nobody read the payload, so which columns this wrote is
          // unknown. Naming them all reports a column the database
          // sets as one this code writes.
          anyUnknownWrite = true;
        } else {
          for (const field of fields) {
            writtenNames.add(field);
          }
        }
      }
    }

    // A wildcard read may use any field, so the field checks are skipped.
    // So is a store no code in this run reaches, since a template read
    // alone would warn about every field of every table.
    if (!anyDefaultShapeRead && inScope.length > 0) {
      const unused: Finding[] = [];
      const mayUse = inDoubtOf.get(container) ?? [];
      for (const field of contract.fields ?? []) {
        // The store computes a derived field, so nobody writes it and
        // neither check applies.
        if (field.derived === true) {
          continue;
        }
        const isRead = readNames.has(field.name);
        const isWritten = writtenNames.has(field.name);
        // An unknown write may have written this field, so nobody can
        // say it went unused.
        if (!isRead && !isWritten && !anyUnknownWrite) {
          unused.push(
            markedLowForEach(
              makeFieldUnusedFinding(provider, binding, field.name),
              [
                onlyFitReason(inScope),
                columnInDoubt(mayUse, field.name, "readOrWritten"),
              ],
            ),
          );
        } else if (isWritten && !isRead) {
          const writing = inScope.filter(({ access }) =>
            access.effect.interaction.fields.includes(field.name),
          );
          unused.push(
            markedLowForEach(
              makeWriteOnlyFinding(provider, binding, field.name),
              [
                onlyFitReason(writing),
                columnInDoubt(mayUse, field.name, "read"),
              ],
            ),
          );
        }
      }
      findings.push(...withStoreCause(unused, provider, binding));
    }
  }

  return findings;
}

/** The declared stores and the accesses of a run, and which of them belong together. */
interface StorageOfRun {
  grounding: Grounding;
  containers: DeclaredContainer[];
  accesses: StorageAccessRecord[];
  reachedFor: (access: StorageAccessRecord) => ReachedName[];
  claimed: Claims;
  inDoubt: StoreInDoubt[];
}

function storageOf(
  summaries: BehavioralSummary[],
  index?: InteractionIndex,
): StorageOfRun {
  const idx = index ?? buildInteractionIndex(summaries);
  const grounding = groundReferences(summaries);
  const containers = declaredContainers(providersOf(idx, "storage"));
  const reachedFor = reachedBy(grounding);
  const accesses = withRelationAccessesPlaced(
    containers,
    accessRecords(idx),
    reachedFor,
  );
  const claimed = claimAccesses(containers, accesses, reachedFor);
  const inDoubt = storesInDoubt(
    containers,
    accesses,
    claimed.possible,
    grounding,
    claimed.reachedByAccess,
  );
  return { grounding, containers, accesses, reachedFor, claimed, inDoubt };
}

/**
 * Several fields of one store that no query reads share a cause: a
 * library that reads the table where suss cannot see it explains all of
 * them, and one rule accepts them together.
 */
function withStoreCause(
  unused: readonly Finding[],
  provider: BehavioralSummary,
  binding: BoundaryBinding,
): Finding[] {
  if (unused.length < 2) {
    return [...unused];
  }
  const semantics = binding.semantics as StorageSemantics;
  const store = storageContainerLabel(semantics);
  const cause: FindingCause = {
    kind: "store",
    key: `store ${storageBoundaryKey(semantics) ?? store}`,
    description: `the queries here don't read ${unused.length} of the fields ${store} declares. A library that reads the table where suss cannot see it, such as an auth adapter, would explain all of them`,
    location: {
      file: provider.location.file,
      line: provider.location.range.start,
      name: store,
    },
  };
  return unused.map((finding) => ({ ...finding, causes: [cause] }));
}

/**
 * A container somebody declared, with what the pass needs about it
 * worked out once. `names` are the two spellings it is declared under,
 * the binding's own (a Prisma model) and the physical one a template
 * states.
 */
export interface DeclaredContainer {
  summary: BehavioralSummary;
  binding: BoundaryBinding;
  semantics: StorageSemantics;
  contract: StorageContractMetadata;
  names: string[];
}

/** Who supplied a grounded name, and which side of grounding it is. */
export interface GroundedBy {
  summary: BehavioralSummary;
  role: "runtime" | "caller";
}

/** A name an access reached, and who supplied it when grounding did. */
export interface ReachedName {
  name: string;
  groundedBy: GroundedBy | null;
  /**
   * Present when the access reached a template or module resource
   * reference rather than a plain string name.
   */
  resource?: GroundedResource;
}

interface Claims {
  byContainer: Map<DeclaredContainer, ClaimedAccess[]>;
  findings: Finding[];
  links: ClaimLink[];
  /** The containers an access might reach, for a name read in part. */
  possible: PossibleLink[];
  /** The names each access used once resolved resource references win over fallback strings. */
  reachedByAccess: Map<StorageAccessRecord, ReachedName[]>;
}

/** An access that the check compares with a container. */
interface ClaimedAccess {
  access: StorageAccessRecord;
  /** What suss read of the name, when that is a part and no other declared name fits. */
  partOfName: string | null;
}

/** One provider claiming one access, and the name that matched. */
interface ClaimLink {
  container: DeclaredContainer;
  access: StorageAccessRecord;
  reached: ReachedName;
}

/** A container that a name read in part could be. */
export interface PossibleLink extends ClaimLink {
  /** Whether it's the only one, so the check compares the two all the same. */
  compared: boolean;
}

function accessRecords(idx: InteractionIndex): StorageAccessRecord[] {
  return interactionsOf(idx, "storage-access", "storage").map((record) => ({
    ...record,
    semantics: record.effect.binding.semantics as StorageSemantics,
  }));
}

/**
 * The names one access reaches. A container that says only where to
 * look is asked about the callers and the runtime's configuration, and
 * an access nobody grounds reaches nothing rather than everything.
 */
function reachedBy(
  grounding: Grounding,
): (access: StorageAccessRecord) => ReachedName[] {
  return (access) => {
    const container = access.semantics.container;
    if (container === null) {
      return [];
    }
    const asWritten: ReachedName = { name: container, groundedBy: null };
    return dispatchByType<BoundaryName, ReachedName[]>(
      {
        literal: () => [asWritten],
        pattern: () => {
          const filled = grounding.filledIn(access.summary, container);
          return filled.length === 0 ? [asWritten] : eachNameOnce(filled);
        },
        reference: (name) =>
          eachNameOnce(
            grounding.groundedNamesFor(access.summary, referenceOf(name)),
          ),
      },
      parseBoundaryName(container),
    );
  };
}

function eachNameOnce(grounded: readonly GroundedName[]): ReachedName[] {
  const reached = new Map<string, ReachedName>();
  for (const { name, source, role, resource } of grounded) {
    const key =
      resource === undefined
        ? `value\u0000${name}`
        : `ref\u0000${resource.logicalId}\u0000${summaryIdentifier(resource.source)}`;
    if (!reached.has(key)) {
      reached.set(key, {
        name,
        groundedBy: { summary: source, role },
        ...(resource === undefined ? {} : { resource }),
      });
    }
  }
  return [...reached.values()];
}

export function declaredContainers(
  summaries: BehavioralSummary[],
): DeclaredContainer[] {
  const containers: DeclaredContainer[] = [];
  for (const summary of summaries) {
    const binding = summary.identity.boundaryBinding;
    if (binding === null) {
      // providersOf returns only summaries with a binding.
      continue;
    }
    const contract = readStorageContract(summary);
    const semantics = binding.semantics as StorageSemantics;
    const names = [semantics.container, contract.physicalTable].filter(
      (name): name is string => name !== undefined && name !== null,
    );
    // A container this reader could not settle claims no accesses,
    // rather than every access that spells it the same way.
    if (names.length === 0) {
      continue;
    }
    containers.push({ summary, binding, semantics, contract, names });
  }
  return containers;
}

/**
 * Which accesses each container is checked against. Every name an access
 * reaches is offered to every container declared under a name that
 * covers it, and the most specific of those takes it. When two are
 * equally specific, neither takes it and a finding says so. A name read
 * in part goes to the one declared name it fits, and to none when it
 * fits several.
 */
function claimAccesses(
  containers: DeclaredContainer[],
  accesses: StorageAccessRecord[],
  reachedFor: (access: StorageAccessRecord) => ReachedName[],
): Claims {
  const byContainer = new Map<DeclaredContainer, ClaimedAccess[]>();
  const findings: Finding[] = [];
  const links: ClaimLink[] = [];
  const possible: PossibleLink[] = [];
  const reachedByAccess = new Map<StorageAccessRecord, ReachedName[]>();
  for (const access of accesses) {
    const allReached = reachedFor(access);
    const resourceRefs = allReached.filter(
      (reached) => reached.resource !== undefined,
    );
    const plainNames = allReached.filter(
      (reached) => reached.resource === undefined,
    );
    const resolvedRuntimes = new Set<BehavioralSummary>();
    const keptReached: ReachedName[] = [];

    for (const reached of resourceRefs) {
      const choice = claimantsOf(containers, access, reached);
      if (choice.chosen.length > 0 && reached.resource !== undefined) {
        resolvedRuntimes.add(reached.resource.source);
        keptReached.push(reached);
      }
      for (const container of choice.chosen) {
        claim(byContainer, container, { access, partOfName: null });
        links.push({ container, access, reached });
      }
    }

    for (const reached of plainNames) {
      // A runtime that already pointed this variable at a declared
      // resource in its own template or module needs no string fallback,
      // which would otherwise leak to an unrelated store with the same
      // physical name.
      if (
        reached.groundedBy?.role === "runtime" &&
        resolvedRuntimes.has(reached.groundedBy.summary)
      ) {
        continue;
      }
      keptReached.push(reached);
      const choice = claimantsOf(containers, access, reached);
      if (choice.tied.length > 0) {
        findings.push(
          makeAmbiguousContainerFinding(access, reached.name, choice),
        );
        continue;
      }
      if (choice.chosen.length === 0) {
        const fitting = mightReach(containers, access, reached.name);
        const only = onlyFit(fitting, access, reached.name);
        for (const { subject: container } of fitting) {
          const compared = only.length > 0;
          possible.push({ container, access, reached, compared });
        }
        for (const container of only) {
          claim(byContainer, container, { access, partOfName: reached.name });
        }
      }
      for (const container of choice.chosen) {
        claim(byContainer, container, { access, partOfName: null });
        links.push({ container, access, reached });
      }
    }
    reachedByAccess.set(access, keptReached);
  }
  return { byContainer, findings, links, possible, reachedByAccess };
}

/** The containers a name read in part could turn out to be. */
function mightReach(
  containers: readonly DeclaredContainer[],
  access: StorageAccessRecord,
  reached: string,
): NameCandidate<DeclaredContainer>[] {
  return readInPart(reached)
    ? candidatesFor(containers, access, (name) => nameMightBe(reached, name))
    : [];
}

/**
 * The containers of the one declared name that a name read in part fits,
 * or none when it fits several. Without fixed text on both sides, any
 * name would fit.
 */
function onlyFit(
  fitting: NameCandidate<DeclaredContainer>[],
  access: StorageAccessRecord,
  reached: string,
): DeclaredContainer[] {
  const declared = fitting.map(({ name }) => name);
  const isOne = new Set(declared.map(namePatternKey)).size === 1;
  const hasText = [reached, ...declared].every(
    (name) => fixedTextLength(name) > 0,
  );
  return isOne && hasText
    ? closestTo(access, fitting).map(({ subject }) => subject)
    : [];
}

function readInPart(reached: string): boolean {
  return parseBoundaryName(reached).type === "pattern";
}

/**
 * The containers that could claim what one access reached. A variable
 * pointing at a template or module resource leads directly to that
 * resource in the same template or module, never by comparing its
 * logical id as text against unrelated tables. A tie on name matching
 * comes back for the caller to report.
 */
function claimantsOf(
  containers: DeclaredContainer[],
  access: StorageAccessRecord,
  reached: ReachedName,
): NameChoice<DeclaredContainer> {
  if (reached.resource !== undefined) {
    const { resource } = reached;
    const matched = containers.filter(
      (container) =>
        inSameStore(container, access) && matchesResource(container, resource),
    );
    return { chosen: matched, tied: [] };
  }
  const candidates = candidatesFor(containers, access, (name) =>
    isReached(name, reached),
  );
  return mostSpecificName(closestTo(access, candidates));
}

/**
 * Whether a declared container is the exact template or module resource
 * a deployment reference points at.
 */
function matchesResource(
  container: DeclaredContainer,
  resource: GroundedResource,
): boolean {
  const runtimeRecognition =
    resource.source.identity.boundaryBinding?.recognition;
  const providerRecognition = container.binding.recognition;
  if (
    runtimeRecognition === undefined ||
    providerRecognition === undefined ||
    runtimeRecognition !== providerRecognition
  ) {
    return false;
  }
  if (!sameService(container.summary, resource.source)) {
    return false;
  }
  if (
    !sameResourceTemplate(
      resource.source.location.file,
      container.summary.location.file,
      runtimeRecognition,
    )
  ) {
    return false;
  }
  return (
    resourceLogicalId(container.summary, runtimeRecognition) ===
    resource.logicalId
  );
}

/**
 * Whether two summaries live in the same resource scope: one
 * CloudFormation template, one Serverless service file (whose
 * `resources:` block carries `#resources`), or one Terraform module
 * directory.
 */
function sameResourceTemplate(
  runtimeFile: string,
  providerFile: string,
  recognition: string,
): boolean {
  if (recognition === "serverless") {
    return serverlessDocument(runtimeFile) === serverlessDocument(providerFile);
  }
  if (recognition === "terraform") {
    return terraformDirectory(runtimeFile) === terraformDirectory(providerFile);
  }
  return runtimeFile === providerFile;
}

function serverlessDocument(file: string): string {
  return file.replace(/#resources$/, "");
}

function terraformDirectory(file: string): string {
  const location = parseDocumentLabel(file)?.location ?? file;
  return path.posix.dirname(location.replaceAll("\\", "/"));
}

/**
 * The logical id a deployment target uses for this declared container.
 * Secondary indexes keep their table's logical id (stripped of
 * `#<index>`), and Terraform drops the resource type segment from
 * `[module.<call>.]<type>.<label>` to match `envVarTargets`.
 */
function resourceLogicalId(
  summary: BehavioralSummary,
  recognition: string,
): string {
  const base = summary.identity.name.split("#")[0] ?? summary.identity.name;
  if (recognition !== "terraform") {
    return base;
  }
  const parts = base.split(".");
  if (parts.length < 2) {
    return base;
  }
  return [...parts.slice(0, -2), parts[parts.length - 1]].join(".");
}

/** Every container of the access's store with a name that `covers` accepts. */
function candidatesFor(
  containers: readonly DeclaredContainer[],
  access: StorageAccessRecord,
  covers: (declared: string) => boolean,
): NameCandidate<DeclaredContainer>[] {
  const candidates: NameCandidate<DeclaredContainer>[] = [];
  for (const container of containers) {
    const name = nameCovering(container, access, covers);
    if (name !== null) {
      candidates.push({ subject: container, name });
    }
  }
  return candidates;
}

function closestTo(
  access: StorageAccessRecord,
  candidates: NameCandidate<DeclaredContainer>[],
): NameCandidate<DeclaredContainer>[] {
  return sameRecognitionFirst(statedEngineFirst(candidates, access), access);
}

/**
 * The candidates left once one of them was read by the library that
 * recorded the access. A table declared both in Drizzle and in Prisma
 * is checked against the Drizzle columns for a Drizzle query.
 */
function sameRecognitionFirst(
  candidates: NameCandidate<DeclaredContainer>[],
  access: StorageAccessRecord,
): NameCandidate<DeclaredContainer>[] {
  const recognition = access.effect.binding.recognition;
  const same = candidates.filter(
    (candidate) => candidate.subject.binding.recognition === recognition,
  );
  return same.length === 0 ? candidates : same;
}

/**
 * The candidates left once one of them states the engine the access
 * uses. A store with no engine on it covers an access on any of them,
 * so it gives way to one declared on the engine the access uses, the
 * same way a name stating more of itself wins over one with a hole.
 */
function statedEngineFirst(
  candidates: NameCandidate<DeclaredContainer>[],
  access: StorageAccessRecord,
): NameCandidate<DeclaredContainer>[] {
  const agreeing: NameCandidate<DeclaredContainer>[] = [];
  for (const candidate of candidates) {
    if (enginesMatch(candidate.subject.semantics, access.semantics)) {
      agreeing.push(candidate);
    }
  }
  return agreeing.length === 0 ? candidates : agreeing;
}

/**
 * Accesses, with every one written under a relation moved to the
 * container that relation arrives at. A call states the relation it
 * went through and never the container behind it, so the walk happens
 * here, over the contract of the container the call itself pairs
 * with. A relation nothing in the run declares drops the access:
 * leaving it on the container the call addressed would count a field
 * on the wrong store.
 */
function withRelationAccessesPlaced(
  containers: DeclaredContainer[],
  accesses: StorageAccessRecord[],
  reachedFor: (access: StorageAccessRecord) => ReachedName[],
): StorageAccessRecord[] {
  const placed: StorageAccessRecord[] = [];
  for (const access of accesses) {
    const path = access.effect.interaction.relationPath ?? [];
    if (path.length === 0) {
      placed.push(access);
      continue;
    }
    if (access.effect.interaction.relationKey === true) {
      placed.push(...keyAccesses(containers, access, reachedFor(access), path));
      continue;
    }
    const targets = relationTargets(
      containers,
      access,
      reachedFor(access),
      path,
    );
    for (const target of targets) {
      placed.push(movedTo(access, target));
    }
    if (targets.length > 0 && returnsRelatedRows(access)) {
      placed.push(...keyAccesses(containers, access, reachedFor(access), path));
    }
  }
  return placed;
}

/**
 * Whether a read through a relation returns the rows across it. One that
 * doesn't read a field only looks rows up by its selector, as a `connect` does.
 */
function returnsRelatedRows(access: StorageAccessRecord): boolean {
  const { kind, fields } = access.effect.interaction;
  return kind === "read" && fields.length > 0;
}

/**
 * The key the path's last relation joins on, as an access of its columns:
 * written by a write that moves a join, read by a read of the related rows.
 */
function keyAccesses(
  containers: DeclaredContainer[],
  access: StorageAccessRecord,
  reached: ReachedName[],
  path: string[],
): StorageAccessRecord[] {
  const relation = path[path.length - 1];
  const keyed: StorageAccessRecord[] = [];
  const seen = new Set<string>();
  for (const name of reached) {
    for (const start of claimantsOf(containers, access, name).chosen) {
      const owner = followRelations(containers, start, path.slice(0, -1));
      if (owner === null) {
        continue;
      }
      const resolved = relationKeyOn(containers, owner.container, relation);
      if (resolved === null || resolved.columns.length === 0) {
        continue;
      }
      const key = `${resolved.container ?? owner.name ?? ""}:${resolved.columns.join(",")}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const placed =
        resolved.container === null
          ? placedOn(access, owner)
          : movedTo(access, resolved.container);
      keyed.push(overKey(placed, resolved.columns));
    }
  }
  return keyed;
}

/** Where a relation's key lives, and its columns there. */
interface RelationKey {
  /** The container name to move the access to, or null to leave it where the relation's hops already placed it. */
  container: string | null;
  columns: string[];
}

/**
 * The key a relation through one field of a container joins on. The
 * README beside this file says where each kind of relation keeps it.
 */
function relationKeyOn(
  containers: DeclaredContainer[],
  container: DeclaredContainer,
  field: string,
): RelationKey | null {
  const declared = (container.contract.fields ?? []).find(
    (candidate) => candidate.name === field,
  );
  if (declared === undefined) {
    return { container: null, columns: [field] };
  }
  if (declared.relationKey !== undefined) {
    return { container: null, columns: declared.relationKey };
  }
  if (declared.joinContainer !== undefined) {
    return joinTableKey(containers, declared.joinContainer);
  }
  const target = relationTargetOf(containers, container, field);
  if (target !== undefined) {
    return keyDeclaredBack(container, target);
  }
  return { container: null, columns: [field] };
}

/** The key the far side declares on its one relation back to `owner`, or null for none or several. */
function keyDeclaredBack(
  owner: DeclaredContainer,
  target: RelationHop,
): RelationKey | null {
  const back = (target.container.contract.fields ?? []).filter(
    (candidate) =>
      candidate.relationKey !== undefined &&
      owner.names.includes(
        relationTypeOf(target.container, candidate.name) ?? "",
      ),
  );
  const [only] = back;
  if (back.length !== 1 || only?.relationKey === undefined) {
    return null;
  }
  return { container: target.name, columns: only.relationKey };
}

/** Every column of the join table behind an implicit many-to-many, or null when nothing declares the table. */
function joinTableKey(
  containers: DeclaredContainer[],
  joinContainer: string,
): RelationKey | null {
  const join = containers.find((candidate) =>
    candidate.names.includes(joinContainer),
  );
  if (join === undefined) {
    return null;
  }
  return {
    container: joinContainer,
    columns: (join.contract.fields ?? []).map((field) => field.name),
  };
}

/** The access, addressed to the container a walk of the path arrived at. */
function placedOn(
  access: StorageAccessRecord,
  hop: RelationHop,
): StorageAccessRecord {
  if (hop.name === null) {
    return access;
  }
  return movedTo(access, hop.name);
}

/** The same access, over a key's columns, with no selector of another container's columns. */
function overKey(
  access: StorageAccessRecord,
  fields: string[],
): StorageAccessRecord {
  const { selector: _selector, ...interaction } = access.effect.interaction;
  return {
    ...access,
    effect: {
      ...access.effect,
      interaction: { ...interaction, fields },
    },
  };
}

/** Where a relation path arrives, from each container that claims the query. */
function relationTargets(
  containers: DeclaredContainer[],
  access: StorageAccessRecord,
  reached: ReachedName[],
  path: string[],
): string[] {
  const targets = new Set<string>();
  for (const name of reached) {
    for (const start of claimantsOf(containers, access, name).chosen) {
      const arrived = followRelations(containers, start, path);
      if (arrived !== null && arrived.name !== null) {
        targets.add(arrived.name);
      }
    }
  }
  return [...targets];
}

/** Where a walk of a relation path ended up. */
interface RelationHop {
  container: DeclaredContainer;
  /** What the last hop was declared as, and null when there was none. */
  name: string | null;
}

/**
 * The container a relation path arrives at, one hop per relation, or
 * null when a hop is a field the contract leaves out, or a field whose
 * type is a container nothing in the run declares. An empty path
 * arrives where it started.
 */
function followRelations(
  containers: DeclaredContainer[],
  start: DeclaredContainer,
  path: string[],
): RelationHop | null {
  let arrived: RelationHop = { container: start, name: null };
  for (const hop of path) {
    const next = relationTargetOf(containers, arrived.container, hop);
    if (next === undefined) {
      return null;
    }
    arrived = next;
  }
  return arrived;
}

/** The container a relation field points at, when the run declares one. */
function relationTargetOf(
  containers: DeclaredContainer[],
  container: DeclaredContainer,
  field: string,
): RelationHop | undefined {
  const type = relationTypeOf(container, field);
  if (type === null) {
    return undefined;
  }
  const target = containers.find((candidate) => candidate.names.includes(type));
  return target === undefined ? undefined : { container: target, name: type };
}

/** The container a relation field points at, list suffix stripped. */
function relationTypeOf(
  container: DeclaredContainer,
  field: string,
): string | null {
  const declared = (container.contract.fields ?? []).find(
    (candidate) => candidate.name === field,
  );
  const type = declared?.type;
  if (type === undefined) {
    return null;
  }
  return type.endsWith("[]") ? type.slice(0, -2) : type;
}

/** The same access, addressed to the container its relation reached. */
function movedTo(
  access: StorageAccessRecord,
  container: string,
): StorageAccessRecord {
  const semantics: StorageSemantics = { ...access.semantics, container };
  return {
    ...access,
    semantics,
    effect: {
      ...access.effect,
      binding: { ...access.effect.binding, semantics },
    },
  };
}

/**
 * Every storage access in a run, with the names it reaches and the
 * providers that claim it, attributed the same way `checkStorage`
 * attributes findings. `suss ask` uses this for a question about a
 * deployed name, so the two never disagree on a pair.
 */
export interface GroundedStorageAccess {
  /** The unit the access is written in. */
  summary: BehavioralSummary;
  /** The access's binding, the same object the summary's effect has. */
  binding: BoundaryBinding;
  /** The container as the access writes it. */
  container: string;
  /**
   * The names the access reaches. `groundedBy` is the summary that
   * supplied a name the container does not state itself: the runtime
   * whose configuration sets the variable, or the caller that passed
   * the value.
   */
  reached: ReachedName[];
  /** The providers that claim this access. */
  providers: BehavioralSummary[];
  /** The providers it might reach, when suss read only part of the name. */
  mayReach: BehavioralSummary[];
  /** Whether the access reads the container or writes it. */
  kind: "read" | "write";
  /** The call as the source writes it, when the effect recorded one. */
  callee: string | undefined;
  /**
   * Present when the container is a reference nothing here grounds:
   * the variable whose deployed value would ground it, or null when a
   * caller's argument would.
   */
  ungrounded?: { variable: string | null };
}

/** A declared store, and every name it is declared under. */
export interface GroundedStorageProvider {
  summary: BehavioralSummary;
  binding: BoundaryBinding;
  /** Its container, and the resource name its contract declares. */
  names: string[];
}

/** An access whose store suss read nothing of, and every declared store it may be. */
export interface UnreadStorageAccess extends UncheckedStore {
  binding: BoundaryBinding;
  mayBe: BehavioralSummary[];
}

export interface GroundedStorage {
  accesses: GroundedStorageAccess[];
  providers: GroundedStorageProvider[];
  unread: UnreadStorageAccess[];
}

export function groundStorageAccesses(
  summaries: BehavioralSummary[],
): GroundedStorage {
  const { grounding, containers, accesses, reachedFor, claimed, inDoubt } =
    storageOf(summaries);
  const providersFor = providersByAccess(claimed.links);
  const mayReachFor = providersByAccess(claimed.possible);

  const grounded = accesses.flatMap((access): GroundedStorageAccess[] => {
    const container = access.semantics.container;
    if (container === null) {
      return [];
    }
    const reached = claimed.reachedByAccess.get(access) ?? reachedFor(access);
    const ungrounded =
      reached.length > 0
        ? undefined
        : dispatchByType<BoundaryName, { variable: string | null } | undefined>(
            {
              literal: () => undefined,
              pattern: () => undefined,
              reference: (name) => ({
                variable: grounding.variableFor(
                  access.summary,
                  referenceOf(name),
                ),
              }),
            },
            parseBoundaryName(container),
          );
    return [
      {
        summary: access.summary,
        binding: access.effect.binding,
        container,
        reached,
        providers: providersFor.get(access) ?? [],
        mayReach: mayReachFor.get(access) ?? [],
        kind: access.effect.interaction.kind === "read" ? "read" : "write",
        callee: access.effect.callee,
        ...(ungrounded === undefined ? {} : { ungrounded }),
      },
    ];
  });

  return {
    accesses: grounded,
    providers: containers.map((container) => ({
      summary: container.summary,
      binding: container.binding,
      names: container.names,
    })),
    unread: inDoubt.flatMap((doubt) =>
      doubt.inPart
        ? []
        : [
            {
              ...uncheckedStore(doubt),
              binding: doubt.access.effect.binding,
              mayBe: doubt.mayBe.map(({ summary }) => summary),
            },
          ],
    ),
  };
}

/** The declared store behind each link, once per access. */
function providersByAccess(
  links: readonly ClaimLink[],
): Map<StorageAccessRecord, BehavioralSummary[]> {
  const byAccess = new Map<StorageAccessRecord, BehavioralSummary[]>();
  for (const { access, container } of links) {
    const found = byAccess.get(access) ?? [];
    if (!found.includes(container.summary)) {
      found.push(container.summary);
    }
    byAccess.set(access, found);
  }
  return byAccess;
}

/**
 * The name this container is declared under that covers what the
 * access reached, or null when the two do not meet. A container with
 * two names offers the one that states more of itself, since that is
 * what the choice between containers is made on.
 */
function nameCovering(
  container: DeclaredContainer,
  access: StorageAccessRecord,
  covers: (declared: string) => boolean,
): string | null {
  const covering = inSameStore(container, access)
    ? container.names.filter(covers)
    : [];
  if (covering.length === 0) {
    return null;
  }
  return covering.reduce((most, name) =>
    fixedTextLength(name) > fixedTextLength(most) ? name : most,
  );
}

/**
 * Whether a declared name is the one an access reached. A name read in
 * part is only a declared name with the same gaps, since `archive_orders`
 * might not be what `archive_{table}` reads.
 */
function isReached(declared: string, reached: ReachedName): boolean {
  return readInPart(reached.name)
    ? namePatternKey(declared) === namePatternKey(reached.name)
    : namesAgree(declared, reached.name) || isSameReference(declared, reached);
}

/**
 * Whether a table and the variable that reaches it are set to the same
 * thing, which the file doesn't say more about. A Serverless table named
 * `${opt:table}` is declared as `opt:table`.
 */
function isSameReference(
  declared: string,
  { name, groundedBy }: ReachedName,
): boolean {
  const reference = referenceFromName(name);
  return (
    groundedBy?.role === "runtime" &&
    reference !== null &&
    [reference.root, ...reference.fields].join(".") === declared
  );
}

/**
 * One access reaching two names can arrive at one container twice. It is
 * certain when one of the names is the container's own.
 */
function claim(
  byContainer: Map<DeclaredContainer, ClaimedAccess[]>,
  container: DeclaredContainer,
  claimed: ClaimedAccess,
): void {
  const already = byContainer.get(container);
  if (already === undefined) {
    byContainer.set(container, [claimed]);
    return;
  }

  const same = already.find(({ access }) => access === claimed.access);
  if (same === undefined) {
    already.push(claimed);
  } else if (claimed.partOfName === null) {
    same.partOfName = null;
  }
}

/** Why a finding about these accesses isn't certain, or null when one of them is surely on this store. */
function onlyFitReason(claimed: readonly ClaimedAccess[]): string | null {
  const [first] = claimed;
  return first === undefined ||
    claimed.some(({ partOfName }) => partOfName === null)
    ? null
    : `suss read only part of the name, "${first.partOfName}", and no other declared ${storageSystemLabel(first.access.semantics)} name fits it`;
}

/**
 * The attributes an access picks items by that the container does not
 * key on. A contract that does not say what identifies an item claims
 * nothing here, and neither does an access that states no selector.
 */
function selectorBeyondKey(
  contract: StorageContractMetadata,
  access: StorageAccessRecord,
): string[] {
  const identifies = contract.identifies;
  if (identifies === undefined || identifies.kind !== "keyFields") {
    return [];
  }
  const selector = access.effect.interaction.selector ?? [];
  return selector.filter((field) => !identifies.fields.includes(field));
}

function readStorageContract(
  summary: BehavioralSummary,
): StorageContractMetadata {
  return readStorageContractMetadata(summary) ?? {};
}

/**
 * How a report writes this store: `aws.dynamodb:editions#by-publication`.
 * It is the storage protocol's `displayLabel` in `@suss/ir-core`, so a
 * key a reader types back matches this pass's index. Returns null for
 * semantics from any other protocol.
 */
export function storageBoundaryKey(semantics: Semantics): string | null {
  return semantics.name === "storage" ? keyOf(semantics) : null;
}

const keyOf = storageLabel;

/**
 * Two containers, both declared under a name covering what one access
 * reached, and neither states more of itself than the other.
 */
function makeAmbiguousContainerFinding(
  access: StorageAccessRecord,
  reached: string,
  choice: NameChoice<DeclaredContainer>,
): Finding {
  const tied = choice.tied;
  const first = tied[0] as NameCandidate<DeclaredContainer>;
  const spelled = tied.map((candidate) => `"${candidate.name}"`).join(", ");
  return {
    kind: "ambiguousProvider",
    boundary: access.effect.binding,
    provider: makeSide(first.subject.summary),
    consumer: makeSide(access.summary, access.transitionId),
    description: `${access.summary.identity.name} reaches "${reached}" on ${storageSystemLabel(access.semantics)}, and ${tied.length} declared containers cover it (${spelled}). Each states as much of its name as the other. There is nothing in this run that says which one the code reaches. The access doesn't pair with any of them, rather than reporting fields and selectors against a container it never touches.`,
    severity: "warning",
  };
}

function makeFieldUnknownFinding(
  provider: BehavioralSummary,
  binding: BoundaryBinding,
  access: StorageAccessRecord,
  field: string,
): Finding {
  const semantics = binding.semantics as StorageSemantics;
  const accessKind = access.effect.interaction.kind;
  const verb = accessKind === "read" ? "selects" : "writes";
  return {
    kind: "boundaryFieldUnknown",
    aspect: accessKind,
    boundary: binding,
    provider: makeSide(provider),
    consumer: makeSide(access.summary, access.transitionId),
    description: `${access.summary.identity.name} ${verb} "${field}" on ${storageContainerLabel(semantics)} (${storageSystemLabel(semantics)}) but the contract has no ${field} field.`,
    severity: "error",
    missing: "nothing",
  };
}

/** A read of a whole item through an access path that copies only some fields. */
function makeWholeItemFinding(
  provider: BehavioralSummary,
  binding: BoundaryBinding,
  access: StorageAccessRecord,
): Finding {
  const semantics = binding.semantics as StorageSemantics;
  return {
    kind: "boundaryFieldUnknown",
    aspect: "read",
    boundary: binding,
    provider: makeSide(provider),
    consumer: makeSide(access.summary, access.transitionId),
    description: `${access.summary.identity.name} reads whole items through ${storageContainerLabel(semantics)} (${storageSystemLabel(semantics)}), which copies only the fields it declares. Anything else comes back absent, and the query doesn't fail.`,
    severity: "error",
    missing: "nothing",
  };
}

function makeSelectorMismatchFinding(
  provider: BehavioralSummary,
  binding: BoundaryBinding,
  access: StorageAccessRecord,
  field: string,
): Finding {
  const semantics = binding.semantics as StorageSemantics;
  const contract = readStorageContract(provider);
  const keys =
    contract.identifies?.kind === "keyFields"
      ? contract.identifies.fields.join(", ")
      : "";
  return {
    kind: "boundarySelectorMismatch",
    aspect: access.effect.interaction.kind,
    boundary: binding,
    provider: makeSide(provider),
    consumer: makeSide(access.summary, access.transitionId),
    description: `${access.summary.identity.name} picks items on ${storageContainerLabel(semantics)} by "${field}", which is not one of its key attributes (${keys}). ${storageSystemLabel(semantics)} refuses a request keyed on anything else, so this fails when it runs.`,
    severity: "error",
  };
}

/**
 * Both unused findings rest on a query asking for the field or picking
 * rows by it, which are the only reads either of them can see.
 */
function askedForNote(field: string, verdict: string): string {
  return `suss counts a column as read only when a query selects it or filters on it, so before you treat ${verdict}, look for code that takes "${field}" off a record it already fetched.`;
}

function makeFieldUnusedFinding(
  provider: BehavioralSummary,
  binding: BoundaryBinding,
  field: string,
): Finding {
  const semantics = binding.semantics as StorageSemantics;
  return {
    kind: "boundaryFieldUnused",
    boundary: binding,
    provider: makeSide(provider),
    consumer: makeSide(provider),
    description: `${storageContainerLabel(semantics)} declares "${field}". The queries here don't read it, and there is no code that writes to it. ${askedForNote(field, "the column as dead")}`,
    severity: "warning",
  };
}

function makeWriteOnlyFinding(
  provider: BehavioralSummary,
  binding: BoundaryBinding,
  field: string,
): Finding {
  const semantics = binding.semantics as StorageSemantics;
  return {
    kind: "boundaryFieldUnused",
    aspect: "read",
    boundary: binding,
    provider: makeSide(provider),
    consumer: makeSide(provider),
    description: `${storageContainerLabel(semantics)} declares "${field}" and code here writes to it, but the queries don't read it. ${askedForNote(field, "the write as pointless")}`,
    severity: "warning",
  };
}
