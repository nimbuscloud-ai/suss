/** Runnable Ruby programs for stored-function and receiver caller tests. */

import {
  commonFieldForSeed,
  distractorsFor,
  makeRng,
  shuffle,
} from "../storedWays.js";

import type { StoredWay } from "../storedWays.js";
import type {
  StoredProgram,
  StoredSnippet,
  StoredWayTable,
  TargetSpec,
} from "./types.js";

const TRACE_RB = [
  "module Trace",
  "  CALL_LOG = []",
  '  @active_caller = ""',
  "",
  "  def self.with_caller(name)",
  "    prev = @active_caller",
  "    @active_caller = name",
  "    yield",
  "  ensure",
  "    @active_caller = prev",
  "  end",
  "",
  "  def self.record_call(target)",
  "    CALL_LOG << [@active_caller, target]",
  "  end",
  "end",
  "",
].join("\n");

const TARGETS_RB = [
  'require_relative "trace"',
  "",
  "module Targets",
  "  def self.target_hit",
  '    Trace.record_call("target_hit")',
  '    "hit"',
  "  end",
  "",
  "  def self.decoy_target",
  '    Trace.record_call("decoy_target")',
  '    "decoy"',
  "  end",
  "",
  "  def self.noop_helper",
  '    "noop"',
  "  end",
  "end",
  "",
].join("\n");

const ACCOUNT_FILES_RB: Readonly<Record<string, string>> = {
  "app/gold.rb": [
    'require_relative "trace"',
    "",
    "class Gold",
    "  def close",
    '    Trace.record_call("Gold.close")',
    '    "gold"',
    "  end",
    "end",
    "",
  ].join("\n"),
  "app/plain.rb": [
    'require_relative "trace"',
    "",
    "class Plain",
    "  def close",
    '    Trace.record_call("Plain.close")',
    '    "plain"',
    "  end",
    "end",
    "",
  ].join("\n"),
  "app/decoy_account.rb": [
    'require_relative "trace"',
    "",
    "class DecoyAccount",
    "  def close",
    '    Trace.record_call("DecoyAccount.close")',
    '    "decoy"',
    "  end",
    "end",
    "",
  ].join("\n"),
};

const ACCOUNT_IMPORTS_RB = [
  'require_relative "decoy_account"',
  'require_relative "gold"',
  'require_relative "plain"',
].join("\n");

const ACCOUNT_TARGETS_RB: readonly TargetSpec[] = [
  {
    logName: "Gold.close",
    label: "Gold.close",
    fileSuffix: "gold.rb",
    askName: "Gold.close",
  },
  {
    logName: "Plain.close",
    label: "Plain.close",
    fileSuffix: "plain.rb",
    askName: "Plain.close",
  },
  {
    logName: "DecoyAccount.close",
    label: "DecoyAccount.close",
    fileSuffix: "decoy_account.rb",
    askName: "DecoyAccount.close",
    decoy: true,
  },
];

function conditionalReceiverSnippet(body: string): StoredSnippet {
  return {
    files: ACCOUNT_FILES_RB,
    imports: ACCOUNT_IMPORTS_RB,
    directBody: "Gold.new.close",
    directSecondBody: "Plain.new.close",
    decoyDirectBody: "DecoyAccount.new.close",
    indirectParams: "flag",
    indirectCalls: ["true", "false"],
    body,
    targets: ACCOUNT_TARGETS_RB,
    expectedRuntime: {
      "Gold.close": ["direct_caller", "indirect_caller"],
      "Plain.close": ["direct_second", "indirect_caller"],
      "DecoyAccount.close": ["decoy_direct_caller"],
    },
  };
}

const DEFAULT_TARGETS_RB: readonly TargetSpec[] = [
  { logName: "target_hit", askName: "target_hit" },
  { logName: "decoy_target", askName: "decoy_target", decoy: true },
];

const DEFAULT_EXPECTED_RB: Readonly<Record<string, readonly string[]>> = {
  target_hit: ["direct_caller", "indirect_caller"],
  decoy_target: ["decoy_direct_caller"],
};

const WAYS: StoredWayTable = {
  fieldLiteral: ({ field }) => ({
    setup: [
      `HandlerLiteral = Struct.new(:${field})`,
      "HANDLER_BOX = HandlerLiteral.new(-> { Targets.target_hit })",
      "DECOY_BOX = HandlerLiteral.new(-> { Targets.decoy_target })",
    ].join("\n"),
    body: `HANDLER_BOX.${field}.call`,
  }),
  fieldClass: ({ field }) => ({
    setup: [
      "class HandlerBox",
      `  attr_reader :${field}`,
      "  def initialize(fn)",
      `    @${field} = fn`,
      "  end",
      "end",
      "HANDLER_BOX = HandlerBox.new(-> { Targets.target_hit })",
      "DECOY_BOX = HandlerBox.new(-> { Targets.decoy_target })",
    ].join("\n"),
    body: `HANDLER_BOX.${field}.call`,
  }),
  listLoop: ({ rng }) => {
    const ordered = shuffle(rng, [
      "-> { Targets.noop_helper }",
      "-> { Targets.target_hit }",
      "-> { Targets.noop_helper }",
    ]);
    return {
      setup: [
        `HANDLERS = [${ordered.join(", ")}]`,
        "UNUSED_LIST = [-> { Targets.decoy_target }]",
      ].join("\n"),
      body: ["HANDLERS.each do |fn|", "  fn.call", "end"].join("\n"),
    };
  },
  mapByKey: ({ rng }) => {
    const entries = shuffle(rng, [
      '"hit" => -> { Targets.target_hit }',
      '"decoy" => -> { Targets.decoy_target }',
      '"noop" => -> { Targets.noop_helper }',
    ]);
    return {
      setup: `HANDLERS = { ${entries.join(", ")} }`,
      body: 'HANDLERS["hit"].call',
    };
  },
  boundFunction: () => ({
    setup: [
      "BOUND_HIT = ->(_tag, _run) { Targets.target_hit }.curry.call(1)",
      "BOUND_DECOY = ->(_tag, _run) { Targets.decoy_target }.curry.call(1)",
    ].join("\n"),
    body: "BOUND_HIT.call(2)",
  }),
  factoryFunction: () => ({
    setup: [
      "def make_invoker(fn)",
      "  -> { fn.call }",
      "end",
      "RUN_HIT = make_invoker(-> { Targets.target_hit })",
      "RUN_DECOY = make_invoker(-> { Targets.decoy_target })",
    ].join("\n"),
    body: "RUN_HIT.call",
  }),
  defineMethod: () => ({
    setup: [
      "class DynamicRunner",
      "  define_method(:invoke_hit) { Targets.target_hit }",
      "  define_method(:invoke_decoy) { Targets.decoy_target }",
      "end",
    ].join("\n"),
    body: "DynamicRunner.new.invoke_hit",
  }),
  methodObject: () => ({
    setup: [
      "BOUND_HIT = Targets.method(:target_hit)",
      "BOUND_DECOY = Targets.method(:decoy_target)",
    ].join("\n"),
    body: "BOUND_HIT.call",
  }),
  publicSend: () => ({
    body: "Targets.public_send(:target_hit)",
  }),
  twoObjectsCrossFile: () => ({
    files: {
      "app/holder.rb": [
        "class AppHolder",
        "  attr_accessor :handlers",
        "end",
        "",
        "APP_STATE = AppHolder.new",
        "",
      ].join("\n"),
      "app/registry.rb": [
        'require_relative "holder"',
        'require_relative "targets"',
        "",
        "class HandlerBag",
        "  def save",
        "    Targets.target_hit",
        "  end",
        "",
        "  def skip",
        "    Targets.decoy_target",
        "  end",
        "end",
        "",
        "APP_STATE.handlers = HandlerBag.new",
        "",
      ].join("\n"),
    },
    imports: ['require_relative "holder"', 'require_relative "registry"'].join(
      "\n",
    ),
    body: "APP_STATE.handlers.save",
  }),
  unreadableBetween: ({ rng }) => {
    const entries = shuffle(rng, [
      '"hit" => Targets.method(:target_hit)',
      '"decoy" => Targets.method(:decoy_target)',
      '"noop" => Targets.method(:noop_helper)',
    ]);
    return {
      imports: 'require "json"',
      setup: `HANDLERS = { ${entries.join(", ")} }`,
      body: [
        'raw = ENV.fetch("SUSS_PICK", \'"hit"\')',
        "picked = JSON.parse(raw)",
        "HANDLERS[picked].call",
      ].join("\n"),
      allowDecoyCaller: "indirect_caller",
      noteMode: "required",
    };
  },
  receiverTernary: () =>
    conditionalReceiverSnippet("(flag ? Gold.new : Plain.new).close"),
  receiverLocal: () =>
    conditionalReceiverSnippet(
      [
        "acct = if flag",
        "         Gold.new",
        "       else",
        "         Plain.new",
        "       end",
        "acct.close",
      ].join("\n"),
    ),
  receiverTwoAssignments: () =>
    conditionalReceiverSnippet(
      [
        "if flag",
        "  acct = Gold.new",
        "else",
        "  acct = Plain.new",
        "end",
        "acct.close",
      ].join("\n"),
    ),
  receiverCaseValue: () =>
    conditionalReceiverSnippet(
      [
        "acct = case flag",
        "       when true then Gold.new",
        "       else Plain.new",
        "       end",
        "acct.close",
      ].join("\n"),
    ),
  subclassOrBase: () => ({
    files: {
      "app/base.rb": [
        'require_relative "trace"',
        "",
        "class Base",
        "  def close",
        '    Trace.record_call("Base.close")',
        '    "base"',
        "  end",
        "end",
        "",
      ].join("\n"),
      "app/derived.rb": [
        'require_relative "base"',
        'require_relative "trace"',
        "",
        "class Derived < Base",
        "  def close",
        '    Trace.record_call("Derived.close")',
        '    "derived"',
        "  end",
        "end",
        "",
      ].join("\n"),
      "app/decoy_account.rb": ACCOUNT_FILES_RB[
        "app/decoy_account.rb"
      ] as string,
    },
    imports: [
      'require_relative "base"',
      'require_relative "decoy_account"',
      'require_relative "derived"',
    ].join("\n"),
    directBody: "Derived.new.close",
    directSecondBody: "Base.new.close",
    decoyDirectBody: "DecoyAccount.new.close",
    indirectParams: "flag",
    indirectCalls: ["true", "false"],
    body: "(flag ? Derived.new : Base.new).close",
    targets: [
      {
        logName: "Derived.close",
        label: "Derived.close",
        fileSuffix: "derived.rb",
        askName: "Derived.close",
      },
      {
        logName: "Base.close",
        label: "Base.close",
        fileSuffix: "base.rb",
        askName: "Base.close",
      },
      {
        logName: "DecoyAccount.close",
        label: "DecoyAccount.close",
        fileSuffix: "decoy_account.rb",
        askName: "DecoyAccount.close",
        decoy: true,
      },
    ],
    expectedRuntime: {
      "Derived.close": ["direct_caller", "indirect_caller"],
      "Base.close": ["direct_second", "indirect_caller"],
      "DecoyAccount.close": ["decoy_direct_caller"],
    },
  }),
  receiverFromEntry: ({ rng }) => {
    const entries = shuffle(rng, [
      '"gold" => Gold.new',
      '"plain" => Plain.new',
    ]);
    return {
      files: ACCOUNT_FILES_RB,
      imports: ACCOUNT_IMPORTS_RB,
      setup: `ACCOUNTS = { ${entries.join(", ")} }`,
      directBody: "Plain.new.close",
      decoyDirectBody: "Gold.new.close",
      body: 'ACCOUNTS["plain"].close',
      targets: [
        {
          logName: "Plain.close",
          label: "Plain.close",
          fileSuffix: "plain.rb",
          askName: "Plain.close",
        },
        {
          logName: "Gold.close",
          label: "Gold.close",
          fileSuffix: "gold.rb",
          askName: "Gold.close",
          decoy: true,
        },
      ],
      expectedRuntime: {
        "Plain.close": ["direct_caller", "indirect_caller"],
        "Gold.close": ["decoy_direct_caller"],
      },
    };
  },
  importedConst: () => ({
    setup: [
      "RUN_FN = Targets.method(:target_hit)",
      "SKIP_FN = Targets.method(:decoy_target)",
    ].join("\n"),
    body: "RUN_FN.call",
  }),
  importedObject: () => ({
    setup:
      "API = { get: Targets.method(:target_hit), skip: Targets.method(:decoy_target) }",
    body: "API[:get].call",
  }),
  importedClassField: () => ({
    setup: [
      "class ApiClient",
      "  attr_reader :get, :skip",
      "  def initialize",
      "    @get = Targets.method(:target_hit)",
      "    @skip = Targets.method(:decoy_target)",
      "  end",
      "end",
      "API = ApiClient.new",
    ].join("\n"),
    body: "API.get.call",
  }),
  importedThirdFileObject: () => ({
    files: {
      "app/api.rb": [
        'require_relative "targets"',
        "",
        "API = { get: Targets.method(:target_hit), skip: Targets.method(:decoy_target) }",
        "",
      ].join("\n"),
    },
    imports: 'require_relative "api"',
    body: "API[:get].call",
  }),
  sameMethodUnreadReceiver: () => ({
    files: {
      "app/account.rb": [
        'require_relative "trace"',
        "",
        "class Account",
        "  def close",
        '    Trace.record_call("Account.close")',
        '    "closed"',
        "  end",
        "end",
        "",
      ].join("\n"),
      "app/decoy_account.rb": ACCOUNT_FILES_RB[
        "app/decoy_account.rb"
      ] as string,
    },
    runnerFiles: {
      "ext_thing.rb": [
        'require_relative "app/account"',
        "",
        "module ExtThing",
        "  def self.load_thing",
        "    Account.new",
        "  end",
        "end",
        "",
      ].join("\n"),
    },
    imports: [
      'require "ext_thing"',
      'require_relative "account"',
      'require_relative "decoy_account"',
    ].join("\n"),
    directBody: "Account.new.close",
    decoyDirectBody: "DecoyAccount.new.close",
    body: "thing = ExtThing.load_thing\nthing.close",
    targets: [
      {
        logName: "Account.close",
        label: "Account.close",
        fileSuffix: "account.rb",
        askName: "Account.close",
      },
      {
        logName: "DecoyAccount.close",
        label: "DecoyAccount.close",
        fileSuffix: "decoy_account.rb",
        askName: "DecoyAccount.close",
        decoy: true,
      },
    ],
    expectedRuntime: {
      "Account.close": ["direct_caller", "indirect_caller"],
      "DecoyAccount.close": ["decoy_direct_caller"],
    },
    noteMode: "required",
  }),
  functionGivenAway: () => ({
    runnerFiles: {
      "ext_registry.rb": [
        "module ExtRegistry",
        "  def self.add(fn)",
        "    fn.call",
        "  end",
        "end",
        "",
      ].join("\n"),
    },
    imports: 'require "ext_registry"',
    body: "ExtRegistry.add(Targets.method(:target_hit))",
    noteMode: "required",
  }),
  everyCallFollowed: () => ({
    body: "Targets.noop_helper",
    expectedRuntime: {
      target_hit: ["direct_caller"],
      decoy_target: ["decoy_direct_caller"],
    },
    noteMode: "forbidden",
  }),
};

export function rubyStoredProgram(
  way: StoredWay,
  seed: number,
): StoredProgram | null {
  const build = WAYS[way];
  if (build === undefined) {
    return null;
  }

  const rng = makeRng(seed * 41 + way.length);
  const distractors = distractorsFor(seed);
  const snippet = build({ rng, field: commonFieldForSeed(seed) });

  const plainDefs = [
    "class PlainRecord",
    "  attr_reader :id, :name, :user",
    "  def initialize(id:, name:, user:)",
    "    @id = id",
    "    @name = name",
    "    @user = user",
    "  end",
    "end",
    ...distractors.map(
      (d) =>
        `${d.varName.toUpperCase()} = PlainRecord.new(id: "${d.idValue}", name: "${d.nameValue}", user: "${d.userValue}")`,
    ),
  ].join("\n");

  const plainReads = distractors
    .map(
      (d) =>
        `${d.varName.toUpperCase()}.id + ${d.varName.toUpperCase()}.name + ${d.varName.toUpperCase()}.user`,
    )
    .join(' + "," + ');

  const entryCallers = [
    "direct_caller",
    ...(snippet.directSecondBody === undefined ? [] : ["direct_second"]),
    "indirect_caller",
    "noise_caller",
    "decoy_direct_caller",
  ];

  const files: Record<string, string> = {
    "app/trace.rb": TRACE_RB,
    "app/targets.rb": TARGETS_RB,
    ...(snippet.files ?? {}),
    "app/entry.rb": [
      'require_relative "targets"',
      ...(snippet.imports === undefined ? [] : [snippet.imports]),
      "",
      plainDefs,
      ...(snippet.setup === undefined ? [] : ["", snippet.setup]),
      "",
      "def direct_caller",
      `  ${snippet.directBody ?? "Targets.target_hit"}`,
      "end",
      ...(snippet.directSecondBody === undefined
        ? []
        : ["", "def direct_second", `  ${snippet.directSecondBody}`, "end"]),
      "",
      `def indirect_caller${snippet.indirectParams === undefined ? "" : `(${snippet.indirectParams})`}`,
      ...snippet.body.split("\n").map((line) => `  ${line}`),
      "end",
      "",
      "def noise_caller",
      `  ${plainReads} + Targets.noop_helper`,
      "end",
      "",
      "def decoy_direct_caller",
      `  ${snippet.decoyDirectBody ?? "Targets.decoy_target"}`,
      "end",
      "",
    ].join("\n"),
  };

  const indirectRuns = (snippet.indirectCalls ?? [""]).map((arg) =>
    arg === ""
      ? 'Trace.with_caller("indirect_caller") { indirect_caller }'
      : `Trace.with_caller("indirect_caller") { indirect_caller(${arg}) }`,
  );
  const runnerSource = [
    'require "json"',
    'require_relative "app/entry"',
    "",
    'Trace.with_caller("direct_caller") { direct_caller }',
    ...(snippet.directSecondBody === undefined
      ? []
      : ['Trace.with_caller("direct_second") { direct_second }']),
    ...indirectRuns,
    'Trace.with_caller("noise_caller") { noise_caller }',
    'Trace.with_caller("decoy_direct_caller") { decoy_direct_caller }',
    "puts JSON.generate(Trace::CALL_LOG)",
    "",
  ].join("\n");

  return {
    lang: "ruby",
    way,
    seed,
    files,
    ...(snippet.runnerFiles === undefined
      ? {}
      : { runnerFiles: snippet.runnerFiles }),
    runnerFile: "__run.rb",
    runnerSource,
    targets: snippet.targets ?? DEFAULT_TARGETS_RB,
    entryCallers,
    expectedRuntime: snippet.expectedRuntime ?? DEFAULT_EXPECTED_RB,
    ...(snippet.allowDecoyCaller === undefined
      ? {}
      : { allowDecoyCaller: snippet.allowDecoyCaller }),
    noteMode: snippet.noteMode ?? "none",
  };
}
