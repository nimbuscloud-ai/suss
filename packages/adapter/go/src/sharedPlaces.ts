/**
 * Where each program serves its own copy of net/http's default ServeMux.
 * The facts have one key for the ServeMux in the whole run, and here
 * each program's copy gets a key of its own. A program that puts another
 * ServeMux in the variable has one copy from before and one from after.
 *
 * When a program starts a server and none of its servers uses its copy,
 * nothing serves the routes on it. In a program with no server that suss
 * can see, and in a library, each route keeps the path it has on the
 * ServeMux.
 */

import { handlersOf } from "./handlerReads.js";
import { readAt } from "./namesSetAgain.js";
import { serversSeen } from "./programServers.js";
import { programsIn } from "./programs.js";
import { stepAround } from "./routerPlaces.js";
import { sharedUses } from "./sharedUses.js";

import type { HandlerReading } from "./handlerReads.js";
import type { RegisteredByImport, SharedRouter } from "./libraryRouters.js";
import type { NameUses } from "./nameUses.js";
import type { GoPackFile } from "./pack.js";
import type { GoNode } from "./parser.js";
import type { LibraryServer, ServerSeen } from "./programServers.js";
import type { Mount, PlaceStep, RouterPlace } from "./routerPlaces.js";
import type { Phase, SharedUses } from "./sharedUses.js";

/** Where something is written: the call, and every file it comes through. */
export interface WrittenIn {
  readonly node: GoNode | null;
  readonly file: string;
  /** The files of the calls it is reached through, as of a helper that registers a route. */
  readonly through: readonly string[];
}

export interface SharedPlaces {
  readonly router: string;
  /** The copies a registration is on, one for each program built with it. */
  readonly copiesOf: (written: WrittenIn) => readonly string[];
  /** The copies an imported package registers on. */
  readonly copiesFilledBy: (one: RegisteredByImport) => readonly string[];
  /** Every copy a program or a library has, less the one tests have. */
  readonly copies: readonly string[];
  /** The mounts of every router, with each one on or of the ServeMux made on or of its copies. */
  readonly mountsBetween: (
    mounts: ReadonlyMap<string, readonly Mount[]>,
    writtenIn: (mount: Mount) => WrittenIn,
  ) => ReadonlyMap<string, readonly Mount[]>;
  readonly served: ReadonlyMap<string, readonly RouterPlace[]>;
  /** Why no request reaches a copy with no place, or null when one may, or when the key is another router's. */
  readonly unserved: (copy: string) => RouterPlace | null;
  /** A server of the copy's program whose handler suss couldn't follow. */
  readonly unfollowed: (copy: string) => PlaceStep | null;
}

export interface SharedSources {
  readonly shared: SharedRouter;
  readonly reading: HandlerReading;
  readonly uses: () => NameUses;
  readonly fromLibraries: readonly LibraryServer[];
  /** The files that pass nil to a server of a library suss doesn't know. */
  readonly servingNil: ReadonlySet<string>;
}

/**
 * What has copies: a program, a library, the packages no program here is
 * built with, or the run's tests. A program in another project may be
 * built with an `unimported` package, and none can be with an `unbuilt` one.
 */
interface Owner {
  readonly kind: "program" | "library" | "unimported" | "unbuilt" | "tests";
  readonly has: (file: string) => boolean;
  readonly uses: SharedUses;
  readonly servers: readonly ServerSeen[];
}

interface Copy {
  readonly key: string;
  readonly owner: Owner;
  /** Unset when the program never replaces the ServeMux. */
  readonly phase: Phase | null;
}

const PHASES: readonly Phase[] = ["before", "after", "unsettled"];

const BARE: RouterPlace = { steps: [], inTests: false };

export function sharedPlaces(
  files: readonly GoPackFile[],
  { shared, reading, uses, fromLibraries, servingNil }: SharedSources,
): SharedPlaces {
  const { db } = reading;
  const parsed = new Map(files.map((file) => [file.parsed.path, file.parsed]));
  const isTest = (file: string): boolean =>
    (parsed.get(file)?.testCode ?? null) !== null;
  const programs = programsIn([...parsed.values()]);
  const servers = serversSeen(files, shared.site, fromLibraries, reading);
  const owner = (kind: Owner["kind"], has: Owner["has"]): Owner => ({
    kind,
    has,
    uses: sharedUses(shared, has, uses, db),
    servers: servers.filter((one) => one.files.every(has)),
  });
  const isLibrary = programs.all.length === 0;
  // An import suss can't resolve would leave out a package that a program does have.
  const isUnimported = (file: string): boolean =>
    !isLibrary &&
    !isTest(file) &&
    programs.of(file).size === 0 &&
    (parsed.get(file)?.module ?? null) !== null;
  const library = owner(
    "library",
    (file) =>
      !isTest(file) && programs.of(file).size === 0 && !isUnimported(file),
  );
  const unimported = owner(
    "unimported",
    (file) => isUnimported(file) && programs.isReachedOutside(file),
  );
  const unbuilt = owner(
    "unbuilt",
    (file) => isUnimported(file) && !programs.isReachedOutside(file),
  );
  const tests = owner("tests", isTest);
  const owners = [
    ...programs.all.map((program) =>
      owner("program", (file) => programs.of(file).has(program)),
    ),
    library,
    unimported,
    unbuilt,
    tests,
  ];
  const copies = owners.flatMap((one, at): Copy[] => {
    const key = `${shared.site}@${at}`;
    return one.uses.replacedBy.length === 0
      ? [{ key, owner: one, phase: null }]
      : PHASES.map((phase) => ({ key: `${key}${phase}`, owner: one, phase }));
  });
  const byKey = new Map(copies.map((copy) => [copy.key, copy]));
  const startsServer = owners.some(
    (one) => one.kind === "program" && one.servers.length > 0,
  );

  const ownersOf = ({ file, through }: WrittenIn): readonly Owner[] => {
    if ([file, ...through].some(isTest)) {
      return [tests];
    }
    const found = owners.filter((one) => [file, ...through].every(one.has));
    return found.length === 0 ? [library] : found;
  };
  /** Each copy a registration is on. One that puts the first ServeMux back leaves nothing in order. */
  const copiesWritten = (written: WrittenIn): readonly Copy[] =>
    ownersOf(written).flatMap((one) => {
      const phase = isPutBack(one)
        ? "unsettled"
        : one.uses.phaseOf(written.node, written.file);
      return copies.filter(
        (copy) =>
          copy.owner === one && (copy.phase === null || copy.phase === phase),
      );
    });

  const routersPut = (one: Owner) =>
    one.uses.replacedBy.flatMap(({ value, file }) =>
      value === null
        ? []
        : handlersOf(readAt(value, file.path, db), reading).flatMap((read) =>
            read.router === null ? [] : [{ router: read.router, read }],
          ),
    );
  const isPutBack = (one: Owner): boolean =>
    routersPut(one).some(({ router }) => router === shared.site);

  /** What the ServeMux handed on by name gives a copy, which is a place with no path when suss can't tell which one was handed on. */
  const inPhase = <T extends Mount | RouterPlace>(
    { phase, owner }: Copy,
    given: readonly T[],
  ): readonly T[] => {
    const { handedOn } = owner.uses;
    if (phase === null || phase === handedOn) {
      return phase === "unsettled" ? [] : given;
    }
    return handedOn === "unsettled" && phase !== "unsettled"
      ? given.map((one) => ({ ...one, unread: "replacedUnsure" as const }))
      : [];
  };

  const replacedAt = ({ uses: { replacedBy } }: Owner) => {
    const [first] = replacedBy;
    return first === undefined
      ? {}
      : {
          lostAt: {
            what: `\`${first.node.text.split("\n")[0]}\``,
            at: {
              file: first.file.path,
              line: first.node.startPosition.row + 1,
            },
          },
        };
  };

  const placesOfCopy = (copy: Copy): readonly RouterPlace[] => {
    const { owner, phase } = copy;
    if (phase === "unsettled") {
      return [{ ...BARE, unread: "replacedUnsure", ...replacedAt(owner) }];
    }
    const named = inPhase(
      copy,
      owner.servers.flatMap(({ places }) => places),
    );
    const isBare = owner.servers.some(({ bare }) => bare === "yes");
    if (isBare && phase === "after") {
      // The bare server is certain, so the other one leaves only the middleware in doubt.
      const others = named.map(({ steps, inTests }) => ({ steps, inTests }));
      return [...others, BARE];
    }
    const mayBeBare = owner.servers.some(({ bare }) => bare !== "no");
    // One that may be bare only casts doubt on the middleware of a place that was read.
    const isPlaced = named.some(({ unread }) => unread === undefined);
    const serves = isBare || (mayBeBare && isPlaced);
    // A server reads the variable at each request, so a bare one never serves the ServeMux from before.
    return phase !== "before" && serves ? [...named, BARE] : named;
  };

  return {
    router: shared.site,
    copies: copies.filter(({ owner }) => owner !== tests).map(({ key }) => key),
    served: new Map(copies.map((copy) => [copy.key, placesOfCopy(copy)])),
    copiesOf: (written) => copiesWritten(written).map(({ key }) => key),
    copiesFilledBy: ({ node, file }) =>
      ownersOf({ node, file, through: [] }).flatMap((one) => {
        const phase = one.uses.phaseOfImport(node, file);
        return copies
          .filter(
            (copy) =>
              copy.owner === one &&
              (copy.phase === null ||
                copy.phase === phase ||
                (phase === "unsettled" && copy.phase !== "unsettled")),
          )
          .map(({ key }) => key);
      }),
    unfollowed: (key) =>
      byKey
        .get(key)
        ?.owner.servers.find(({ unfollowed }) => unfollowed !== null)
        ?.unfollowed ?? null,
    unserved: (key) => {
      const copy = byKey.get(key);
      if (copy === undefined) {
        return null;
      }
      const { owner, phase } = copy;
      if (phase === "before") {
        const unread = owner.uses.escapes(phase)
          ? "replacedUnsure"
          : "replaced";
        return { ...BARE, unread, ...replacedAt(owner) };
      }
      if (owner.kind === "unimported" && startsServer) {
        return { ...BARE, unread: "notImported" };
      }
      if (owner.kind === "unbuilt" && startsServer) {
        return { ...BARE, unread: "notBuilt" };
      }
      const [server] = owner.servers;
      const mayServe =
        owner.kind !== "program" ||
        owner.servers.some(({ bare }) => bare === "maybe") ||
        [...servingNil].some(owner.has) ||
        owner.uses.escapes(phase);
      return server === undefined || mayServe
        ? null
        : { ...BARE, unread: "notServed", lostAt: server.startedAt };
    },
    mountsBetween: (mounts, writtenIn) => {
      const between = new Map<string, readonly Mount[]>();
      const add = (router: string, more: readonly Mount[]): void => {
        between.set(router, [...(between.get(router) ?? []), ...more]);
      };
      /** A mount as made on each copy, when it is made on the ServeMux. */
      const onCopies = (mount: Mount, isOwn: (one: Copy) => boolean) =>
        mount.on !== shared.site
          ? [mount]
          : copiesWritten(writtenIn(mount))
              .filter(isOwn)
              .map(({ key }) => ({ ...mount, on: key }));
      for (const [router, made] of mounts) {
        if (router !== shared.site) {
          add(
            router,
            made.flatMap((mount) => onCopies(mount, () => true)),
          );
          continue;
        }

        for (const copy of copies) {
          const own = made.filter(
            (mount) =>
              mount.inTests || ownersOf(writtenIn(mount)).includes(copy.owner),
          );
          const on = own.flatMap((mount) =>
            onCopies(mount, (one) => one.owner === copy.owner),
          );
          add(copy.key, inPhase(copy, on));
        }
      }
      for (const { key, owner, phase } of copies) {
        // The program's own router in the variable is served wherever the variable is.
        const put = phase === "after" ? routersPut(owner) : [];
        const isOnly = owner.uses.replacedBy.length === 1;
        for (const { router, read } of put) {
          const step = stepAround(read, router, reading);
          const mount: Mount = { step, on: key, inTests: false };
          if (router !== shared.site) {
            add(router, [
              isOnly ? mount : { ...mount, unread: "replacedUnsure" },
            ]);
          }
        }
      }
      for (const { key, owner, phase } of copies) {
        // With a mount in sight, a server that may be bare as well would go unsaid.
        const isMounted = between.get(key)?.some((mount) => !mount.inTests);
        const maybe = owner.servers.find(({ bare }) => bare === "maybe");
        const isCurrent = phase === null || phase === "after";
        const isServed = owner.servers.some(
          ({ bare, places }) => bare === "yes" || places.length > 0,
        );
        if (isMounted === true && maybe && isCurrent && !isServed) {
          const { step } = maybe;
          add(key, [{ step, on: null, inTests: false, unread: "maybeServed" }]);
        }
      }
      return between;
    },
  };
}
