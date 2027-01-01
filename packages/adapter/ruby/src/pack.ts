/**
 * The contract a Ruby pack implements.
 *
 * Each language adapter keeps its own pack contract until a second
 * implementation shows which parts can be shared. Anything a library
 * defines, such as its call names, keywords and scalars, comes in as pack
 * data. This package hardcodes none of it.
 */

import type {
  MessageBusTechnology,
  RequestSpellingMetadata,
  ServedBesideEntry,
  TypeShape,
} from "@suss/behavioral-ir";
import type {
  ClassBodyDeclaration,
  DeclaredDiscoveryPattern,
  InvocationRecognizer,
  OtherMethods,
  PackWords,
  PatternPack,
  RequestRecognizer,
  RunReads,
  SubclassOfMatch,
  TestCasesMatch,
  UnreadFunction,
} from "@suss/extractor";
import type { UnwrapsByName } from "@suss/resolution";
import type { BodyBlockKind, BodyBlocks } from "./ast.js";
import type { ConstantPathConvention } from "./constantPath.js";
import type { ResponseClasses } from "./paths/statusClasses.js";
import type { GraphqlTypeNameConvention } from "./scope.js";

/** The inflections every pack in the run read from its project, pooled in the order the packs are listed. */
export function inflectionsIn(packs: readonly RubyPack[]): RbInflections {
  const pooled: RbInflections = {
    acronyms: [],
    irregular: [],
    uncountable: [],
    singular: [],
  };
  for (const pack of packs) {
    pooled.acronyms?.push(...(pack.inflections?.acronyms ?? []));
    pooled.irregular?.push(...(pack.inflections?.irregular ?? []));
    pooled.uncountable?.push(...(pack.inflections?.uncountable ?? []));
    pooled.singular?.push(...(pack.inflections?.singular ?? []));
  }
  return pooled;
}

/** Every class-body declaration the run's packs make, pooled in the order the packs are listed. */
export function classBodiesIn(
  packs: readonly RubyPack[],
): ClassBodyDeclaration[] {
  return packs.flatMap((pack) => pack.classBodies ?? []);
}

/** Every body block the run's packs declare, pooled, with each optional flag defaulted to false. */
export function bodyBlocksIn(packs: readonly RubyPack[]): BodyBlocks {
  const pooled = new Map<string, BodyBlockKind>();
  for (const pack of packs) {
    for (const declared of pack.bodyBlocks ?? []) {
      pooled.set(declared.name, {
        moduleOnly: declared.moduleOnly ?? false,
        definesClassMethods: declared.definesClassMethods ?? false,
        moduleBody: declared.moduleBody ?? false,
        passesItsOptions: declared.passesItsOptions ?? false,
      });
    }
  }
  return pooled;
}

export interface RubyPack {
  name: string;
  /**
   * Part of the cache key. Bump it on any change that affects discovered
   * units or extracted summaries. The CLI also adds a hash of the loaded
   * pack file and its config to the key, so a pack run through the CLI
   * re-extracts after an edit even when it declares no version.
   */
  version?: string;
  /**
   * Files outside the walked `.rb` set whose content this pack reads,
   * given the files the run is about to walk. Their content goes into the
   * cache key, so editing one of them forces a re-extract.
   */
  discoveryInputs?: (files: readonly string[]) => string[];
  /**
   * Files the library renders through ERB when the app boots, such as
   * Rails' `config/database.yml`, as absolute paths. The adapter reads
   * each one as the Ruby in its tags, run when the app loads, so a read of
   * `ENV` there goes on a load-time unit for the file.
   */
  bootTemplates?: () => string[];
  /** Wire protocol for the boundary bindings the pack produces, e.g. "http-graphql". */
  protocol: string;
  /** True when the framework matches routes in registration order rather than by path specificity. */
  routesInOrder?: boolean;
  discovery: RubyDiscoveryPattern[];
  /** Patterns every adapter reads the same way, through the module ops over this adapter's facts. */
  declaredDiscovery?: DeclaredDiscoveryPattern[];
  /** The requests the library sends, as a pack declared with `@suss/recognize` compiles them. */
  requestRecognizers?: readonly RequestRecognizer[];
  /** The classes the library's responses come in, by status, as Net::HTTP's `Net::HTTPNotFound`. */
  responseClasses?: ResponseClasses;
  /**
   * The library's exception classes by name, so a `rescue` of one can be
   * matched with what `raisesOnFailure` raises. A controller pack lists
   * its own on its pattern, which also says the status each one gets.
   */
  libraryExceptions?: Record<string, LibraryException>;
  /** The library's model calls that read or write the database. */
  storage?: RbStoragePattern[];
  /**
   * What the library reads out of a model's class body: the calls that
   * declare an association, register a callback or define a class method.
   */
  classBodies?: ClassBodyDeclaration[];
  /** What the library's own calls give back, `Account.find(id)` one `Account`, as a `pack()` pack states it. */
  words?: PackWords;
  /** The calls the library offers for sending the store a statement the project wrote itself. */
  rawSql?: RbRawSqlPattern[];
  /**
   * The hooks a pack declared with `@suss/recognize` compiles to. Each one
   * is run over every call in a method, with the ops over the facts on its
   * context, as the TypeScript adapter runs them.
   */
  invocationRecognizers?: readonly InvocationRecognizer[];
  /**
   * The same pack's hooks for a statement written as SQL, which TypeScript
   * also runs over a tagged template. Ruby has none, so these run over
   * every call too.
   */
  accessRecognizers?: readonly InvocationRecognizer[];
  /**
   * The same pack's hook for a block or a lambda a call hands over, which
   * it can claim as a unit of its own. The hook is handed the method the
   * block is written in, and the calls the method runs on its context.
   */
  subUnits?: PatternPack["subUnits"];
  /**
   * The methods an action calls with no receiver to read the request,
   * such as Rails' `params` and `request`. An action is handed no
   * parameter for the request, so without these a value read off one is
   * not known to come from the request.
   */
  requestAccessors?: string[];
  /** Where an action reads each part of the request, recorded on every action the pack finds. */
  requestSpelling?: RequestSpellingMetadata;
  /** Where an action reads which method the request used, in the same words, for an action routed at several. */
  requestMethod?: string[][];
  /** What an action reads to ask whether the request used one method, such as Rails' `request.post?`. */
  requestMethodTests?: { path: string[]; method: string }[];
  /**
   * What else serves requests beside the pack's routes, as a framework
   * pack states it. The adapter lists the static directories, and each
   * controller pattern's `routedElsewhere` adds what its routing sends
   * somewhere suss does not read.
   */
  servedBeside?: {
    staticDirectories: readonly string[];
    /** The methods that get a response at a route's path though the route doesn't list them. */
    otherMethods?: OtherMethods;
  };
  /** Calls that read a model through a batching loader, where the model is an argument instead of the receiver. */
  loaders?: RbLoaderPattern[];
  /** Calls in a class or module body whose block runs as part of that body. */
  bodyBlocks?: RbBodyBlock[];
  /** Calls that rescue some classes their block raises and don't raise them again. */
  suppressingCalls?: RbSuppressingCall[];
  /** Words and rules the project added to the library's inflector. They are tried before the adapter's defaults. */
  inflections?: RbInflections;
  /** Methods the library offers that hand back the argument at `argument`, keyed on the module the callee comes from. */
  transparentWrappers?: UnwrapsByName[];
  /**
   * Methods the library adds to every object, nil included, that hand
   * back the receiver or nil when it is blank, such as ActiveSupport's
   * `presence`. A read followed by one of these and `||` has a fallback.
   */
  blankToNil?: string[];
  /**
   * Methods the library adds to every object, nil included, that tell
   * whether the receiver is present, and what each returns for a present
   * one, such as ActiveSupport's `present?` and `blank?`.
   */
  presenceMethods?: Record<string, boolean>;
  /** How the library builds test records from named factories. */
  factories?: RbFactories[];
  /** How a class-based test runner declares tests, as Minitest does. */
  testClasses?: RbTestClasses[];
  /** How the library writes a test, so each one becomes a `test` unit a PRD scenario can list under `coveredBy`. */
  tests?: RbTestCases[];
  /** How the library runs a method later in a worker, and the calls that enqueue it. */
  jobs?: RbJobPattern[];
}

/**
 * A background job library. A job's method becomes a `consumer` unit on
 * a message-bus channel, and a call that enqueues it becomes a message
 * send to that channel. DESIGN.md says how the adapter reads each kind.
 */
export type RbJobPattern = RbJobClasses | RbMailers;

/**
 * Job classes with one method the worker runs, as ActiveJob and Sidekiq
 * write them: `ReportJob.perform_later(id)` runs `ReportJob#perform(id)`.
 * The channel is the class, with the queue the class declares in front.
 */
export interface RbJobClasses {
  type: "jobClasses";
  messageBus: MessageBusTechnology;
  /** Library bases a job class extends, as a project writes them: `ActiveJob::Base`. */
  baseClasses: string[];
  /** Library modules a job class includes: `Sidekiq::Job`. */
  modules: string[];
  /** The instance method the worker runs: `perform`. */
  performMethod: string;
  /** The class methods that enqueue a job, each with the position its first job argument is at: `perform_in` takes the delay first. */
  enqueueMethods: Record<string, number>;
  /** Class methods that return the job with options set, so an enqueue can be called on their result: `set`. */
  optionMethods: string[];
  /** The class-body calls that declare the job's queue. */
  queueDeclarations: RbQueueDeclaration[];
}

/** A class-body call that declares a job's queue, and where it takes the queue. */
export interface RbQueueDeclaration {
  /** `queue_as`, or `sidekiq_options`. */
  call: string;
  /** Where the call takes the queue: positionally for `queue_as :exports`, or under a keyword for `sidekiq_options queue: "push"`. */
  queue: RbArgumentPlace;
}

/**
 * Mailers, as ActionMailer writes them: every public instance method is
 * a message, and `UserMailer.welcome(user).deliver_later` enqueues
 * `UserMailer#welcome(user)`. The channel is `UserMailer.welcome`.
 */
export interface RbMailers {
  type: "mailers";
  messageBus: MessageBusTechnology;
  /** Library bases a mailer extends: `ActionMailer::Base`. */
  baseClasses: string[];
  /** The calls on a built message that enqueue it: `deliver_later`. */
  enqueueMethods: string[];
  /** Class methods that return the mailer with parameters set, so the message can be built on their result: `with`. */
  optionMethods: string[];
}

/**
 * Tests written as nested blocks, the way RSpec writes them:
 * `describe Order do; it "cancels" do ... end; end`. `@suss/recognize`
 * reads the groups, the examples, the shared groups and the hooks that
 * `cases` declares, and each example is a `test` unit whose name is its
 * group titles and its own. The rest says what a `let` or a `subject` a
 * group writes gives the examples in it, which the adapter states before
 * the value facts exist, and how an example checks a result or replaces
 * something.
 */
export interface RbTestCases {
  /** The match's `calls` form says which calls open a group, declare an example, write a shared group and include one. */
  cases: TestCasesMatch;
  /** Calls that define a value an example reads by name, run when it is first read: `let`. */
  lazyValues: string[];
  /** The same, run before every example whether it reads the value or not: `let!`. */
  eagerValues: string[];
  /** Calls that define the group's subject, lazily and eagerly: `subject`, `subject!`. */
  subjectNames: { lazy: string[]; eager: string[] };
  /** Calls an example makes on itself to read the subject: `subject`, `is_expected`. */
  subjectReads: string[];
  /** The one of those that gives back the subject itself: `subject`. A group given a class has that class's `new` as its subject unless it says otherwise. */
  subjectValue: string;
  /** The call that gives back the class the nearest group around was given: `described_class`. */
  describedClass: string;
  /**
   * The matchers the library makes up from a predicate method, as
   * `be_cancelled` calls `cancelled?` on what the expectation is about.
   * One the match's `runner.names` lists is the runner's own instead.
   */
  predicateMatchers: RbPredicateMatcher[];
  /** How an example states an expectation, which a predicate matcher is given to. */
  expectations: RbExpectations;
}

/**
 * Tests written as a class, the way Minitest and Rails' test cases write
 * them. `@suss/recognize` reads the cases the match declares, and each
 * becomes a `test` unit named by the class and then the test's method
 * name. A `test "..." do` block is a method only when a class-body
 * declaration states the method it defines.
 */
export interface RbTestClasses {
  cases: TestCasesMatch;
}

/**
 * How a test data library builds a record from a factory it looks up by
 * name, so a value a test builds with `create(:order)` or
 * `Fabricate(:order)` is known to be one of the factory's class. The
 * adapter reads the definitions wherever the run finds them, and the
 * builds in the files it reads as tests.
 */
export interface RbFactories {
  /** Calls that define a factory, given its name first: `factory`, `Fabricator`. */
  definitionMethods: string[];
  /** Keywords a definition gives its class under, as a constant or a string: `class`, `class_name`. */
  classKeywords: string[];
  /** Keywords a definition gives the factory it builds on under: `parent`, `from`. A name no factory has is read as a class. */
  parentKeywords: string[];
  /** Whether a definition written in another's block builds on it, as a nested FactoryBot factory does. */
  nestedDefinitionsInherit: boolean;
  /** Calls that build one record from the factory their first argument names. */
  builders: RbFactoryBuilder[];
}

/** One build call: `create`, or `Fabricate.build` with `receiver` set. */
export interface RbFactoryBuilder {
  method: string;
  /** The constant the call is made on, when it is made on one. */
  receiver?: string;
}

/**
 * A matcher the library makes up from a predicate method: a matcher
 * written `prefix` and a name calls `methodPrefix`, that name and
 * `methodSuffix` on the value the expectation is about, so `be_local`
 * calls `local?` and `have_key` calls `has_key?`.
 */
export interface RbPredicateMatcher {
  prefix: string;
  methodPrefix: string;
  methodSuffix: string;
}

/**
 * How an example states an expectation: `expect(order).to be_open`, on
 * the argument of a `starts` call, or `is_expected.to be_open`, on the
 * subject through `onSubject`. `runs` are the calls given the matcher.
 */
export interface RbExpectations {
  starts: string[];
  onSubject: string;
  runs: string[];
}

/**
 * The words and rules a project registered with its library's inflector.
 * Where a project writes them depends on the library, so the pack reads
 * them and passes the result here. The adapter applies them the same way
 * for every library.
 */
export interface RbInflections {
  /** Words a constant name keeps in capitals: with `API`, `api_token` becomes `APIToken`. */
  acronyms?: string[];
  /** A plural and the singular it comes from: `["people", "person"]`. */
  irregular?: Array<[plural: string, singular: string]>;
  /** Words spelled the same in both numbers. */
  uncountable?: string[];
  /** A rule turning a word singular, and what the part it matched becomes. A rule written `/body/flags` is a pattern; anything else is the text to replace. */
  singular?: Array<[rule: string, replacement: string]>;
}

/**
 * A receiverless call in a class or module body whose block runs as part
 * of that body, so what the block declares belongs to the class. Ruby has
 * no such call of its own. When no pack declares one, every block is read
 * as an ordinary block.
 */
export interface RbBodyBlock {
  /** The call as a project writes it, `included`. */
  name: string;
  /** Set when the library offers the call only to modules, as with a concern's `included`. */
  moduleOnly?: boolean;
  /** Set when a `def` in the block defines a method on the class itself instead of on an instance. */
  definesClassMethods?: boolean;
  /**
   * Set when the block is the body of a module the call makes, as
   * `concerning :Name do` makes a concern. A block the library offers
   * only to modules, such as `included do`, then counts inside it.
   */
  moduleBody?: boolean;
  /**
   * Set when the call adds the options it's given to every call in its
   * block, as `with_options only: :show do` does. A call passes its own
   * options over these. A block that takes a parameter adds them only to
   * the calls made on that parameter.
   */
  passesItsOptions?: boolean;
}

/**
 * A call that runs its block under a rescue of some classes, and doesn't
 * raise them again, as ActiveRecord's `transaction` does with
 * `ActiveRecord::Rollback`. A raise of one of them in the block, or in a
 * method the block calls, stops at the call, and the code after the call
 * runs either way. The call matches on its method name, whatever its
 * receiver, unless the call resolves to a method the project defines.
 */
export interface RbSuppressingCall {
  /** The method as a project writes it, `transaction`. */
  method: string;
  /**
   * The classes it rescues, by their full names, or `"arguments"` for a
   * call that takes them as its arguments, as `suppress(KeyError)` does.
   */
  classes: string[] | "arguments";
  /** Set for a method a project calls without a receiver, as it calls one of Kernel's. */
  withoutReceiver?: boolean;
  /**
   * How often a call runs its block: `"always"` once, the default, or
   * `"sometimes"` once or not at all, as `find_or_create_by` runs it only
   * when it creates a record.
   */
  runsBlock?: "always" | "sometimes";
  /**
   * The version of a gem the entry applies from, compared on its major
   * and minor numbers against the version the project's Gemfile.lock
   * locks. Where the lock can't be read, the call may rescue the classes.
   */
  from?: { gem: string; version: string };
}

/**
 * Ruby code declares no return types, so a call is matched by what its
 * receiver inherits from. A model is any class whose ancestry reaches one
 * of `baseClasses`, including through a base class the project declares
 * in between.
 *
 * `reads` and `writes` list every database call the library makes. A
 * method in neither list belongs to the project or the language, and the
 * reach walk follows it.
 */
export interface RbStoragePattern {
  /** Base classes the library provides for models, `ActiveRecord::Base` for Rails. */
  baseClasses: string[];
  /** Methods the library defines that change what is stored. */
  writes: string[];
  /** Methods the library defines that run a query. */
  reads: string[];
  /** Methods whose result is the model again: one record, or a relation a later read narrows to one. */
  givesBack: string[];
  /**
   * Methods on the model that take a statement the project wrote itself,
   * and where each one takes it. The tables come from the statement
   * instead of the model's own container, and the statement is read in
   * the dialect of `storageSystem`.
   */
  statements?: Record<string, RbArgumentPlace>;
  /** The token the library writes where a bind value goes, ActiveRecord's `?`. */
  bindPlaceholder?: string;
  /** The methods the library runs by itself around a write, as registered by `after_commit :sync_search`. */
  callbacks?: RbModelCallbacks;
  /** Methods that pick rows by the primary key when given a positional argument, and that key's column. */
  byPrimaryKey?: RbPrimaryKeyLookup;
  /** Read methods whose symbol arguments are the columns they ask for. */
  columnArguments?: string[];
  /**
   * Read methods that return a scalar, boolean, or primary-key list rather
   * than whole rows (`count`, `exists?`, `ids`, `sum`, etc.). Every other
   * read returns whole rows (`["*"]`) unless a `columnArguments` method in
   * the chain narrowed the columns.
   */
  nonRowReads?: string[];
  /** Which database is behind the connection. The project decides this, so the pack passes it in. */
  storageSystem: "postgresql" | "mysql" | "sqlite";
  /** The exception each of these methods raises when the row is missing or does not save, ActiveRecord's `RecordNotFound` from `find`. */
  raises?: Array<{ exception: string; methods: string[] }>;
}

/**
 * A library whose calls take SQL the project wrote, instead of building
 * it from a model. Ruby code declares no types, so the adapter finds the
 * receiver's type by following it back to the library call that produced
 * it. The chain starts at `constantName`, one of `clientBuilders` returns
 * a client, and `addressing` calls narrow that client to part of the store
 * before the statement or row call.
 */
export interface RbRawSqlPattern {
  /** The constant the library's calls start at, `PG` or `Google::Cloud::Bigquery`. */
  constantName: string;
  /**
   * Base classes whose subclasses return a client the same way the
   * constant does, `ActiveRecord::Base` for Rails. `Account.connection`
   * and a bare `connection` inside the model reach the same store as the
   * base class itself.
   */
  baseClasses?: string[];
  /** Methods on that constant that return a client, `connect` for the pg gem. */
  clientBuilders: string[];
  /** Calls that narrow a client to part of the store and return a value the later calls are made on. */
  addressing?: Record<string, RbAddressingCall>;
  /** Calls that take a statement, and where each one takes it. */
  statements?: Record<string, RbArgumentPlace>;
  /** The token the library writes where a bind value goes, when the dialect's parser does not read it. */
  bindPlaceholder?: string;
  /** Calls that read or write rows of an addressed container with no statement, `insert` on a BigQuery table. */
  rowCalls?: Record<string, RbRowCall>;
  /** Which store is behind the calls, in OpenTelemetry's semantic convention names: `postgresql`, `gcp.bigquery`. */
  storageSystem: string;
  /**
   * Which dialect the statements are written in. This can differ from the
   * store: BigQuery's store is `gcp.bigquery` and its dialect is
   * `bigquery`. There is no default, because a wrong dialect would read
   * the wrong tables without any warning.
   */
  dialect: string;
  /** The namespace the calls reach when neither the chain nor the table name gives one. Defaults to "default". */
  scope?: string;
}

/** A call that selects which part of the store the later calls reach, `bigquery.dataset("core")`. */
export interface RbAddressingCall extends RbArgumentPlace {
  /** Which part of the address this call gives. */
  says: "scope" | "container";
}

/** A call that reads or writes rows without a statement. */
export interface RbRowCall {
  kind: "read" | "write";
  /**
   * Where the call can take the container, for a library that offers the
   * same call on the container and one level above it: BigQuery's
   * `table.insert(rows)` and `dataset.insert("accounts", rows)`. The
   * argument is read only when the chain reached no container, since on
   * a container the same place is passed the rows or a file.
   */
  container?: RbArgumentPlace;
}

/** Where a call takes one of its arguments. When a call passes it both ways, the keyword wins. */
export interface RbArgumentPlace {
  /** The index of the positional argument. */
  at: number;
  /** The keyword the argument can be passed under instead. */
  keyword?: string;
}

/**
 * The methods a model registers in its class body for the library to
 * run when a write happens. A body that writes through the model runs
 * them too, so their effects belong to that body. The pack's class-body
 * declaration says which events each registering call covers.
 */
export interface RbModelCallbacks {
  /** Each write method the pattern declares, and the events it fires. */
  eventOf: Record<string, string[]>;
}

/** Which methods take the primary key positionally, and what that column is called. */
export interface RbPrimaryKeyLookup {
  methods: string[];
  /** The column the library uses unless a model sets another. */
  column: string;
}

/**
 * A loader that batches reads of a model for the caller, such as
 * graphql-ruby's dataloader. The call that picks what to load gets the
 * model as a constant argument, so the read is recorded against that
 * model as if the call were made on it. A storage pattern from another
 * pack in the run decides whether the constant is a model at all.
 */
export interface RbLoaderPattern {
  /** The receiverless call that returns the loader, `dataloader`. */
  loader: string;
  /** The method on the loader that picks a source and its arguments, `with`. */
  pick: string;
  /** The methods on a picked source that perform the read, `load` and `load_all`. */
  reads: string[];
  /** Receiverless calls that pick and read in one call, with the model among the arguments: `dataload` and `dataload_record`. */
  shortcuts: string[];
  /**
   * Where `pick` takes the project's own source class, and the method
   * the library runs on it. The read happens in that method, so whatever
   * it reaches is reported on every body that loads through it.
   */
  source?: RbLoaderSource;
}

/** The source class a loader is given, and the method the library runs on it. */
export interface RbLoaderSource {
  /** The position `pick` takes the source class at, 0 for `dataloader.with(Source, ...)`. */
  at: number;
  /** The method the library runs on the source, `fetch`. */
  method: string;
}

export type RubyDiscoveryPattern = GraphqlObjectFields | ControllerActions;

/** One route to a controller action. */
export interface ControllerRoute {
  method: string;
  path: string;
  /** True for a route served with no `.{format}` in a framework that adds one; see `ControllerActions.optionalFormat`. */
  formatless?: true;
}

/** A route the routing declares, with the action it sends to as the routing writes it, such as `orders#show`. */
export interface DeclaredRoute extends ControllerRoute {
  to: string;
  /** True when a routing constraint narrows which requests match this route beyond method and path. */
  narrowed?: true;
}

/**
 * The folders the routing listed and the files it read from them. A stored
 * run reads the routing again when one of them changes.
 */
export interface RoutingReads extends Pick<RunReads, "files" | "listings"> {
  /** The files with a loop that suss threw an error on, for the run to list. */
  readonly functionsUnread?: readonly UnreadFunction[];
}

/**
 * A class whose ancestry reaches one of `baseClassNames` or
 * `ancestryRootClassNames` is a controller, and every instance method it
 * defines directly is an action. `routesFor` binds each action to the
 * methods and paths the project's routing gives it, one unit per route.
 * An action with no route is still discovered, with no boundary binding.
 */
export interface ControllerActions {
  type: "controllerActions";
  /** Bases a project's controllers extend, such as `ApplicationController`. A base is not itself a controller. */
  baseClassNames: string[];
  /** The directory a bare superclass name is looked up under, which depends on the project's layout. */
  root: string;
  /** Other directories the project autoloads constants from, each read as the top of the namespace, after `root`. */
  autoloadRoots?: string[];
  /**
   * The library's own exception classes, with the classes each one
   * inherits from, so a handler for a base class counts. `status` is
   * what the library sends when an action raises one and no handler
   * rescues it, Rails' `rescue_responses`.
   */
  libraryExceptions?: Record<string, LibraryException>;
  pathConvention: ConstantPathConvention;
  /** Acronyms the project registers with the inflector. The path convention keeps each one as one word: `ActivityPub` becomes `activitypub`. */
  acronyms?: string[];
  /** The library's own classes a project's controller chain ends at. A class extending one directly is a controller too. */
  ancestryRootClassNames: string[];
  /** The status a response gets when the action does not set one. */
  defaultStatusCode: number;
  /** The receiverless calls an action uses to send a status. Without them, every action reports the default. */
  responseStatusCalls?: RbStatusCall[];
  /**
   * How an action sets the status before it responds. A response call
   * that writes no status of its own, and the implicit render, send the
   * last one set on the path.
   */
  statusWrites?: RbStatusWrite[];
  /** The number for each status name the library accepts in place of a number. For Rails this is Rack's symbol table. */
  statusCodeNames?: Record<string, number>;
  /** The call whose block responds differently for each format the request asks for, Rails' `respond_to`. */
  formatSwitch?: RbFormatSwitch;
  /**
   * The receiverless call that says whether the action has already
   * responded, Rails' `performed?`. A response ends the path it is on, so
   * a path still being read has not responded, and a test of this call
   * comes out false there.
   */
  respondedQuery?: string;
  /**
   * Methods every controller inherits from the library, which for Rails
   * are `params`, `render` and the rest of what `ActionController` mixes
   * in. Nothing in the project defines them, so a receiverless call to
   * one is left off the action's effect list.
   */
  inheritedMethodNames?: string[];
  /**
   * How the running action reads its own name: Rails' `action_name` and
   * `params[:action]`. A filter's condition that tests only this has one
   * answer for each action, so it isn't left as a condition.
   */
  ownActionName?: { method: string; entry: { of: string; key: string } };
  /** Absolute path of the routes file this pattern read, used in the gap `routingGaps` can report. */
  routesFile: string;
  /**
   * Every method and path the project's routing gives one controller
   * action, in the order they are declared, or none.
   */
  routesFor: (
    controllerQualifiedName: string,
    actionName: string,
  ) => readonly ControllerRoute[];
  /**
   * Whether the framework also serves a route with `.{format}` after its
   * path, as Rails serves `/search.json` from `get "search"`. A route
   * marked `formatless`, and one whose path ends in a slash, get none.
   */
  optionalFormat?: boolean;
  /** One message for each kind of routing declaration the pattern could not read. Calling it again returns the same list. */
  routingGaps?: () => readonly string[];
  /**
   * The paths the routing sends to something suss does not read, such as
   * an app a `mount` puts under a path, and a declaration it could not
   * read at all, which may serve any path.
   */
  routedElsewhere?: () => readonly ServedBesideEntry[];
  /**
   * Every route the routing declares. A route no action in the run
   * serves goes to a controller suss did not recognize, such as an
   * `ActionController::Metal` subclass, so it may serve its path.
   */
  declaredRoutes?: () => readonly DeclaredRoute[];
  /** What the routing read, once it has been read. */
  routingReads?: () => RoutingReads;
  /** The class-level calls that run one of the controller's own methods around its actions, Rails' `before_action` and `rescue_from`. */
  filters?: RbControllerFilter[];
  /**
   * The module nested in an included one whose methods the including class
   * gets as class methods, Rails' `ClassMethods`. A class method can
   * declare filters or remove them, so the filters are read through it.
   */
  classMethodsModule?: string;
}

/**
 * A class-body call that registers a method for the library to run around
 * a controller's actions. A class inherits what its ancestors register, so
 * a filter on `ApplicationController` applies to every action in the
 * project.
 */
export interface RbControllerFilter {
  /** The call as a controller writes it, `before_action`. */
  name: string;
  /**
   * Where the call takes the method: `argument` for the leading symbol
   * of `before_action :require_login`, `withKeyword` for the `with:` of
   * `rescue_from ActiveRecord::RecordNotFound, with: :not_found`. It is
   * `library` for a call that takes none, because the library makes a
   * check of its own, as `http_basic_authenticate_with` does.
   */
  methodFrom: "argument" | "withKeyword" | "library";
  /** The status the library sends to a request that fails its own check. */
  rejectsWith?: number;
  /** Set when the library runs the method only for an action that raised, as `rescue_from` does. */
  onThrow?: boolean;
  /** The call that removes the filter again, `skip_before_action` for `before_action`. */
  skippedBy?: string;
  /** The keywords that limit a filter to some of the actions, Rails' `only` and `except`. */
  actionKeywords?: { include: string; exclude: string };
  /**
   * The keywords that give what to test on each request, Rails' `if` for
   * a test that has to be true and `unless` for one that has to be false.
   * On a skip each means the opposite, since a skip takes the filter off
   * for the requests that pass it.
   */
  conditionKeywords?: { holds: string; fails: string };
}

/**
 * A call an action makes to send a response, and where that call takes
 * the status. When a call passes the status both ways the keyword wins,
 * as in Rails for `head :ok, status: :created`.
 */
export interface RbStatusCall {
  /** The call's own name as an action writes it, `render` for Rails. */
  name: string;
  /** The keyword whose value gives the status, `status` for Rails. */
  statusKeyword?: string;
  /** The index of the positional argument giving the status, 0 for Rails' `head :no_content`. */
  statusArgument?: number;
  /**
   * The status this call sends when the action passes none. Rails'
   * `redirect_to` sends 302, while `render` sends the controller default,
   * so a default declared here takes precedence over `defaultStatusCode`.
   */
  defaultStatusCode?: number;
  /**
   * Set for a call that checks the request and responds only when the
   * check fails, as Rails' `authenticate_or_request_with_http_basic` does
   * for missing credentials. The path goes on when the check passes.
   */
  checksTheRequest?: boolean;
  /** The keyword whose value the library sends as a JSON body, `json` for Rails' `render json:`. */
  bodyKeyword?: string;
  /**
   * Methods that turn the value they are called on into that same JSON,
   * so `render json: { ok: true }.to_json` sends the hash. Only a call
   * with no arguments counts, since `as_json(only: ...)` drops keys.
   */
  bodySerializers?: string[];
}

/**
 * An assignment that sets the status of the response before the action
 * sends it, `response.status = 404` or `self.status = :created` in Rails.
 */
export interface RbStatusWrite {
  /** What the assignment is written on: `self`, or a call with no receiver such as `response`. */
  receiver: string;
  /** The setter's name without its `=`, `status` for Rails. */
  attribute: string;
}

/** One of a library's exception classes. */
export interface LibraryException {
  /** Every class it inherits from, nearest first, up to `Exception`. */
  ancestors: string[];
  /** The status the library responds with when nothing rescues it. */
  status?: number;
}

/**
 * A receiverless call whose block responds one way per format the request
 * asks for. Each call on the block's parameter, `format.json { ... }`, is
 * one branch, and the request runs the first one whose format it accepts.
 * When none does, the library raises.
 */
export interface RbFormatSwitch {
  /** The call's own name, `respond_to` for Rails. */
  name: string;
  /**
   * The names of the format that accepts every request, Rails' `any` and
   * its alias `all`. A call to one of them is the catch-all only when it
   * lists no formats. `format.any(:html, :atom)` is an arm like any other.
   */
  matchesEvery?: readonly string[];
}

/**
 * The methods a library runs on a wired class before the one that
 * resolves the field. A hook that raises ends the field with that
 * exception. A hook whose value is false or nil stops the field, and the
 * resolver never runs. Any other value lets the field go on to the next
 * hook, then to the resolver.
 */
export interface RbResolverHooks {
  /** The hook methods, in the order the library runs them. */
  methods: string[];
  /**
   * True when the library takes a list's first element as the hook's
   * answer, so `return false, payload` stops the field and returns the
   * payload in its place.
   */
  answerIsListHead?: boolean;
  /**
   * The class the library raises when a hook listed here returns false
   * with no payload. A hook not listed makes the field resolve to null
   * instead. graphql-ruby raises for `authorized?` and returns null for
   * `ready?`.
   */
  refusalRaises?: Record<string, string>;
}

/** How a library reads whether a field's value, or the items of a list it returns, can be null. */
export interface RbGraphqlNullability {
  /** The keyword on a field or type call, and inside a list type, that says whether the value can be null. */
  keyword: string;
  /** The class-level call a wired class makes to say whether the field it resolves can be null. */
  callName?: string;
  /** Whether a field can be null when nothing says. */
  nullableByDefault: boolean;
  /** Whether a list's items can be null when the list type does not say. */
  listItemsNullableByDefault: boolean;
}

/**
 * A type the library generates from another one when a method is called
 * on it, such as `CampaignType.connection_type`. In every name below,
 * `{type}` is replaced with the wrapped type's GraphQL name, and a ref
 * named `{type}` alone is the wrapped type.
 */
export interface RbGraphqlTypeWrapper {
  /** The name of the type the field returns. */
  name: string;
  /** Each type the wrapper generates, by name, with its fields. */
  types: Record<string, Record<string, TypeShape>>;
  /**
   * Other types the method takes as keyword arguments, keyed by the ref
   * name in `types` that each one replaces, with the library type used
   * when the call passes none.
   */
  typeArguments?: Record<string, { keyword: string; fallback: string }>;
}

/** A class or module whose ancestry reaches one of the type bases declares GraphQL fields through DSL calls in its own body. */
export interface GraphqlObjectFields {
  type: "graphqlObjectFields";
  /**
   * Which classes are object types and which calls in their bodies are
   * fields, as `@suss/recognize`'s `subclassOf` reads them: each field's
   * name, its type's name, and whether a wiring keyword or the type's
   * own method resolves it.
   */
  fields: SubclassOfMatch;
  /** The directory a wiring keyword's referenced class is looked up under, which depends on the project's layout. */
  root: string;
  /** Other directories the project autoloads constants from, each read as the top of the namespace, after `root`. */
  autoloadRoots?: string[];
  pathConvention: ConstantPathConvention;
  /** Acronyms the project registers with the inflector. The path convention keeps each one as one word. */
  acronyms?: string[];
  /** The DSL call declaring one schema field in an object type's body. */
  fieldCallName: string;
  /** The DSL call declaring a referenced class's own return type. */
  typeCallName: string;
  /** The keyword a field call can give its type under, in place of its second positional argument. */
  typeKeyword?: string;
  /** The class-level call that sets a type's GraphQL name, in place of the one `typeNameConvention` derives. */
  typeNameCallName?: string;
  /** How a field says its value can be null. Without it, a resolver's output says nothing about null. */
  nullability?: RbGraphqlNullability;
  /** Methods that, called on a type class, give a type the library generates from it, keyed by method name. */
  typeWrappers?: Record<string, RbGraphqlTypeWrapper>;
  /** Object types the library defines itself, which a generated type refers to, by name with their fields. */
  libraryTypes?: Record<string, Record<string, TypeShape>>;
  /** Classes whose instance, when a resolver returns one, the library reports as an error in place of the field's value. */
  returnedErrorClassNames?: string[];
  argumentCallName: string;
  /** The method a wired class defines to resolve the field it is wired to. */
  resolverMethodName: string;
  /** The methods the library runs on a wired class before `resolverMethodName`, any of which can stop the field. */
  resolverHooks?: RbResolverHooks;
  /** The library's own classes that a project's class chain ends at. */
  ancestryRootClassNames: string[];
  /** The keyword on an argument call that says whether the argument is required. */
  requiredKeyword: string;
  /** Whether an argument is required when its call does not pass the required keyword. */
  requiredDefault: boolean;
  /** The keyword that overrides `camelizeDefault` for a single name. */
  camelizeKeyword: string;
  /** Whether a snake_case symbol is exposed in camelCase when the call does not say. */
  camelizeDefault: boolean;
  /** The scalar names the library accepts in a type position, and the shape of each. List only the library's own. */
  scalars: Record<string, TypeShape>;
  /** Module prefixes a project can write in front of those scalar names when it spells out the full path. */
  scalarNamePrefixes: string[];
  typeNameConvention: GraphqlTypeNameConvention;
  /**
   * A base class that changes a mutation's wire contract. When a wired
   * class's ancestry reaches `ancestorClassName`, the library wraps every
   * declared argument into one input-object argument called
   * `argumentName` and adds `extraFields` to it. graphql-ruby's
   * RelayClassicMutation does this: on the wire the mutation takes a
   * single required `input`, whose fields are the declared arguments plus
   * an optional `clientMutationId`.
   */
  argumentWrapping?: {
    ancestorClassName: string;
    argumentName: string;
    extraFields: Record<string, { type: TypeShape; required: boolean }>;
  };
}
