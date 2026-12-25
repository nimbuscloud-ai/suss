/** Runnable Ruby programs for stored-function caller tests. */

import {
  commonFieldForSeed,
  distractorsFor,
  makeRng,
  shuffle,
} from "../storedWays.js";

import type { StoredWay } from "../storedWays.js";
import type { StoredProgram, StoredWayTable } from "./types.js";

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

const RUNNER_RB = [
  'require "json"',
  'require_relative "app/entry"',
  "",
  'Trace.with_caller("direct_caller") { direct_caller }',
  'Trace.with_caller("indirect_caller") { indirect_caller }',
  'Trace.with_caller("noise_caller") { noise_caller }',
  'Trace.with_caller("decoy_direct_caller") { decoy_direct_caller }',
  "puts JSON.generate(Trace::CALL_LOG)",
  "",
].join("\n");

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
    };
  },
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
      "  Targets.target_hit",
      "end",
      "",
      "def indirect_caller",
      ...snippet.body.split("\n").map((line) => `  ${line}`),
      "end",
      "",
      "def noise_caller",
      `  ${plainReads} + Targets.noop_helper`,
      "end",
      "",
      "def decoy_direct_caller",
      "  Targets.decoy_target",
      "end",
      "",
    ].join("\n"),
  };

  return {
    lang: "ruby",
    way,
    seed,
    files,
    runnerFile: "__run.rb",
    runnerSource: RUNNER_RB,
    targetHit: "target_hit",
    decoyTarget: "decoy_target",
    callers: {
      direct: "direct_caller",
      indirect: "indirect_caller",
      noise: "noise_caller",
      decoyDirect: "decoy_direct_caller",
    },
  };
}
