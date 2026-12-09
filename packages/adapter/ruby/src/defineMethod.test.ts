import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { readDynamicNames } from "./defineMethod.js";
import {
  collectFileConstants,
  emitConstantBindings,
} from "./facts/constants.js";
import { emitValueFacts, nodeId } from "./facts/values.js";
import { bodyBlocksIn } from "./pack.js";
import { parseRuby } from "./parser.js";
import { walkDefinitions } from "./scope.js";
import { bindEvaluator, methodDefinitionsIn } from "./values/evaluator.js";

import type { RbBodyBlock } from "./pack.js";
import type { RbNode } from "./parser.js";

const CONCERN_BLOCKS: RbBodyBlock[] = [
  { name: "included", moduleOnly: true },
  { name: "class_methods", moduleOnly: true, definesClassMethods: true },
];

async function dynamicFor(
  files: Record<string, string>,
  bodyBlocks: RbBodyBlock[] = CONCERN_BLOCKS,
) {
  const db = new Database();
  const blocks = bodyBlocksIn([
    { name: "test", protocol: "http", discovery: [], bodyBlocks },
  ]);
  const parsed: { file: string; root: RbNode }[] = [];
  const definitions = new Map<string, RbNode>();
  const constants = [];
  const classKeyByName = new Map<string, string>();
  for (const [file, source] of Object.entries(files)) {
    const root = (await parseRuby(source)).rootNode as unknown as RbNode;
    parsed.push({ file, root });
    emitValueFacts(db, file, root, blocks);
    for (const [key, method] of methodDefinitionsIn(file, root)) {
      definitions.set(key, method);
    }
    constants.push(collectFileConstants(file, root));
    walkDefinitions(root, (info) => {
      classKeyByName.set(info.qualifiedName, nodeId(file, info.node));
    });
  }
  emitConstantBindings(db, constants);
  bindEvaluator(db, { files: parsed, definitions });
  const dynamic = readDynamicNames(
    db,
    new Map(parsed.map(({ file, root }) => [file, root])),
  );
  return {
    db,
    ofClass: (name: string) => dynamic.get(classKeyByName.get(name) ?? ""),
  };
}

describe("readDynamicNames", () => {
  it("leaves out loop rows not keyed on a block, and calls a name with no node in the run unreadable", () => {
    const db = new Database();
    db.add("definesMethodFrom", ["f.rb:0-40", "f.rb:10-13"]);
    db.add("definesMethodFrom", ["f.rb#Subject", "f.rb#name"]);
    db.add("elementOf", ["key", "f.rb#KEYS"]);
    db.add("elementOf", ["f.rb#key", "f.rb#KEYS"]);
    db.add("positionOf", ["at", "f.rb#key"]);

    const names = readDynamicNames(db, new Map());
    expect(names.get("f.rb:0-40")).toEqual({
      names: new Set(),
      bodiesByName: new Map(),
      patterns: [],
      unreadable: true,
    });
    expect(names.get("f.rb#Subject")?.unreadable).toBe(true);
  });

  it("reads define_method inside a concern class method called from a class body", async () => {
    const { ofClass } = await dynamicFor({
      "remote_asset.rb": [
        "module RemoteAsset",
        "  class_methods do",
        "    def remote_attachment(attachment_name, limit, attribute_name: nil)",
        '      attribute_name ||= :"#{attachment_name}_remote_url"',
        '      define_method(:"download_#{attachment_name}!") do |url = nil|',
        "        url",
        "      end",
        '      define_method(:"#{attribute_name}=") do |url|',
        "        url",
        "      end",
        "    end",
        "  end",
        "end",
        "",
      ].join("\n"),
      "asset.rb": [
        "class Asset",
        "  include RemoteAsset",
        "  remote_attachment :payload, 100, attribute_name: :source_url",
        "  remote_attachment :preview, 50",
        "end",
        "",
      ].join("\n"),
    });

    const defined = ofClass("Asset");
    expect([...(defined?.names ?? [])].sort()).toEqual([
      "download_payload!",
      "download_preview!",
      "preview_remote_url=",
      "source_url=",
    ]);
    expect(defined?.patterns).toEqual([]);
    expect(defined?.unreadable).toBe(false);
    const body = defined?.bodiesByName.get("download_payload!")?.[0];
    expect(body?.file).toBe("remote_asset.rb");
    expect(body?.enclosingQualifiedName).toBe("RemoteAsset");
    expect(body?.node.type).toBe("do_block");
  });

  it("falls back to a pattern when a class-body macro call passes an unread argument", async () => {
    const { ofClass } = await dynamicFor({
      "macros.rb": [
        "class Base",
        "  def self.remote_attachment(kind)",
        '    define_method(:"download_#{kind}!") { 1 }',
        "  end",
        "end",
        "class Child < Base",
        "  remote_attachment ENV_KIND",
        "end",
        "",
      ].join("\n"),
    });

    const defined = ofClass("Child");
    expect([...(defined?.names ?? [])]).toEqual([]);
    expect(defined?.patterns).toHaveLength(1);
    expect(defined?.patterns[0]?.pattern.test("download_payload!")).toBe(true);
    expect(defined?.patterns[0]?.pattern.test("other")).toBe(false);
    expect(defined?.patterns[0]?.body?.node.type).toBe("block");
  });

  it("reads a macro called from another concern's included block for the including class", async () => {
    const { ofClass } = await dynamicFor({
      "remote_asset.rb": [
        "module RemoteAsset",
        "  class_methods do",
        "    def remote_attachment(kind)",
        '      define_method(:"download_#{kind}!") { 1 }',
        "    end",
        "  end",
        "end",
        "",
      ].join("\n"),
      "avatar_concern.rb": [
        "module Profile::Badge",
        "  included do",
        "    remote_attachment :badge",
        "  end",
        "end",
        "",
      ].join("\n"),
      "profile.rb": [
        "class Profile",
        "  include RemoteAsset",
        "  include Profile::Badge",
        "end",
        "",
      ].join("\n"),
    });

    const defined = ofClass("Profile");
    expect([...(defined?.names ?? [])]).toEqual(["download_badge!"]);
    expect(defined?.bodiesByName.get("download_badge!")?.[0]?.file).toBe(
      "remote_asset.rb",
    );
  });

  it("binds splat parameters and loops inside a class method", async () => {
    const { ofClass } = await dynamicFor({
      "flags.rb": [
        "class Base",
        "  def self.define_flags(*names)",
        "    names.each do |name|",
        '      define_method(:"#{name}?") { true }',
        "    end",
        "  end",
        "end",
        "class Feature < Base",
        "  define_flags :enabled, :archived",
        "end",
        "",
      ].join("\n"),
    });

    expect([...(ofClass("Feature")?.names ?? [])].sort()).toEqual([
      "archived?",
      "enabled?",
    ]);
  });

  it("records a null body when define_method passes a proc value instead of an inline block", async () => {
    const { ofClass } = await dynamicFor({
      "subject.rb": [
        "class Subject",
        "  define_method(:computed, handler_proc)",
        "  define_method(:inline_lambda, ->(x) { x })",
        "end",
        "",
      ].join("\n"),
    });

    const defined = ofClass("Subject");
    expect(defined?.bodiesByName.get("computed")).toEqual([null]);
    expect(defined?.bodiesByName.get("inline_lambda")?.[0]?.node.type).toBe(
      "lambda",
    );
  });

  it("handles optional parameters, splat arguments, proc bodies, self calls, and prepended concerns", async () => {
    const { ofClass } = await dynamicFor({
      "macros.rb": [
        "module ExtraMacros",
        "  class_methods do",
        "    def make_reader(name, prefix = :read)",
        '      define_method(:"#{prefix}_#{name}", proc { 1 })',
        "    end",
        "",
        "    def make_default",
        "      define_method(:default_entry) { 1 }",
        "    end",
        "  end",
        "end",
        "",
      ].join("\n"),
      "holder.rb": [
        "module Holder",
        "  included do",
        "    make_reader :title",
        "    make_reader :body, :load",
        "    make_reader(*DYNAMIC_ARGS)",
        "    self.make_default",
        "    Other.make_default",
        "  end",
        "end",
        "",
      ].join("\n"),
      "target.rb": [
        "class Target",
        "  prepend ExtraMacros",
        "  prepend Holder",
        "  make_default",
        "end",
        "",
      ].join("\n"),
    });

    const defined = ofClass("Target");
    expect([...(defined?.names ?? [])].sort()).toEqual([
      "default_entry",
      "load_body",
      "read_title",
    ]);
    expect(defined?.bodiesByName.get("read_title")?.[0]?.node.type).toBe(
      "block",
    );
    expect(defined?.patterns).toHaveLength(1);
    expect(defined?.patterns[0]?.pattern.test("read_item")).toBe(true);
  });
});
