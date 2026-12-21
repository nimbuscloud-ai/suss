import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { createFixtureProject, createTestProject } from "@suss/test-project";

import { reactFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const raise = (msg: string): never => {
  throw new Error(msg);
};

// ---------------------------------------------------------------------------
// Fixture project: loads fixtures/react/*.tsx in memory
// ---------------------------------------------------------------------------

const fixturesDir = path.resolve(__dirname, "../../../../fixtures/react");

async function runAdapter(): Promise<BehavioralSummary[]> {
  const project = createFixtureProject(fixturesDir, "*.tsx");

  const adapter = createTypeScriptAdapter({
    project,
    frameworks: [reactFramework()],
  });

  return await adapter.extractAll();
}

// ---------------------------------------------------------------------------
// Pack-shape structural checks
// ---------------------------------------------------------------------------

describe("reactFramework: pack shape", () => {
  it("finds a component by its default export, by any capitalised export that returns JSX, and by the calls that boot an app", () => {
    const pack = reactFramework();
    expect(pack.name).toBe("react");
    expect(new Set(pack.discovery.map((pattern) => pattern.kind))).toEqual(
      new Set(["component"]),
    );
    expect(pack.discovery.map((pattern) => pattern.match)).toEqual([
      { type: "namedExport", names: ["default"] },
      expect.objectContaining({
        type: "namedExport",
        pattern: "^[A-Z]",
        bodyEndsIn: "element",
      }),
      ...[
        { method: "render", handler: { at: 0, through: "element" } },
        { handler: { at: 1, through: "element" } },
        { method: "hydrate", handler: { at: 0, through: "element" } },
        { handler: { at: 0, through: "element" } },
      ].map((boot) =>
        expect.objectContaining({
          type: "registeredFunction",
          in: "file",
          ...boot,
        }),
      ),
    ]);
  });

  it("declares a jsxReturn terminal for render outputs", () => {
    const pack = reactFramework();
    const jsxTerminal = pack.terminals.find((t) => t.kind === "render");
    expect(jsxTerminal).toBeDefined();
    expect(jsxTerminal?.match).toEqual({ type: "jsxReturn" });
  });

  it("declares componentProps input mapping at position 0", () => {
    const pack = reactFramework();
    if (pack.inputMapping.type !== "componentProps") {
      throw new Error("expected componentProps");
    }
    expect(pack.inputMapping.paramPosition).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Integration: run the adapter against the JSX fixtures
// ---------------------------------------------------------------------------

describe("reactFramework: integration", () => {
  let summaries: BehavioralSummary[];
  beforeAll(async () => {
    summaries = await runAdapter();
  }, 90_000);

  it("discovers every component the fixture exports or boots", () => {
    const components = summaries.filter((s) => s.kind === "component");
    const names = components.map((s) => s.identity.name).sort();
    expect(names).toEqual([
      "App",
      "Badge",
      "Banner",
      "Button",
      "Checkout",
      "Clock",
      "Conditional",
      "Counter",
      "Dashboard",
      "EffectyComponent",
      "FilterButton",
      "Form",
      "Greeting",
      "Inbox.Root",
      "Legacy",
      "MenuItemLabel",
      "Nav",
      "Popup",
      "Profile",
      "RowBuilder",
      "SaveBar",
      "Settings",
      "Sidebar",
      "Storefront",
      "Ticker",
      "Toast",
      "Toolbar",
      "UserCard",
      "Widget",
    ]);
  });

  it("names a root booted under another name by the tag the boot writes", () => {
    const shell = summaries.find((s) => s.location.file.endsWith("shell.tsx"));
    expect(shell?.identity.name).toBe("App");
  });

  it("Counter emits one Input per destructured prop (role = prop name, type resolved)", () => {
    const counter =
      summaries.find((s) => s.identity.name === "Counter") ??
      raise("Counter summary not found");
    const inputs = counter.inputs;
    const byName = new Map(
      inputs.map((i) => {
        if (i.type !== "parameter") {
          throw new Error("expected parameter input");
        }
        return [i.name, i] as const;
      }),
    );
    expect([...byName.keys()].sort()).toEqual(["initial", "label", "onChange"]);
    expect(byName.get("label")?.role).toBe("label");
    expect(byName.get("initial")?.role).toBe("initial");
    expect(byName.get("onChange")?.role).toBe("onChange");

    // Types come back as named-ref TypeShapes whose `.name` is the
    // TypeScript-printed type. Exact formatting varies slightly across
    // ts-morph versions, so assert on key substrings rather than
    // exact-string match.
    const labelShape = byName.get("label")?.shape;
    expect(labelShape?.type).toBe("ref");
    if (labelShape?.type === "ref") {
      expect(labelShape.name).toContain("string");
    }
    const initialShape = byName.get("initial")?.shape;
    if (initialShape?.type === "ref") {
      expect(initialShape.name).toContain("number");
    }
    const onChangeShape = byName.get("onChange")?.shape;
    if (onChangeShape?.type === "ref") {
      expect(onChangeShape.name).toContain("=>"); // arrow-function type
    }
  });

  it("Greeting emits a single whole-object Input (non-destructured)", () => {
    const greeting =
      summaries.find((s) => s.identity.name === "Greeting") ??
      raise("Greeting summary not found");
    const inputs = greeting.inputs;
    expect(inputs).toHaveLength(1);
    if (inputs[0].type !== "parameter") {
      throw new Error("expected parameter input");
    }
    expect(inputs[0].name).toBe("props");
    expect(inputs[0].role).toBe("props");
  });

  it("UserCard has two transitions: early-return-null and render div", () => {
    const userCard =
      summaries.find((s) => s.identity.name === "UserCard") ??
      raise("UserCard summary not found");
    const transitions = userCard.transitions;
    // Source order: early return null first, then render path
    expect(transitions).toHaveLength(2);
    expect(transitions[0].output.type).toBe("return");
    expect(transitions[1].output.type).toBe("render");
    if (transitions[1].output.type === "render") {
      expect(transitions[1].output.component).toBe("div");
    }
    // The render path is the fall-through (no extra condition beyond
    // the implicit negation of the early return).
    expect(transitions[1].isDefault).toBe(true);
  });

  it("Nav renders a fragment (root element name is 'Fragment')", () => {
    const nav =
      summaries.find((s) => s.identity.name === "Nav") ??
      raise("Nav summary not found");
    expect(nav?.transitions).toHaveLength(1);
    const out = nav.transitions[0].output;
    expect(out.type).toBe("render");
    if (out.type === "render") {
      expect(out.component).toBe("Fragment");
    }
  });

  it("Button renders a self-closing element wrapped in parens", () => {
    const button =
      summaries.find((s) => s.identity.name === "Button") ??
      raise("Button summary not found");
    expect(button?.transitions).toHaveLength(1);
    const out = button.transitions[0].output;
    expect(out.type).toBe("render");
    // <button type="button">...</button> is a regular (not self-closing)
    // JSX element: exercised to confirm getTagNameNode works across
    // both shapes.
    if (out.type === "render") {
      expect(out.component).toBe("button");
    }
  });

  // -------------------------------------------------------------------
  // Phase 1.6: nested render tree (Output.render.root)
  // -------------------------------------------------------------------

  it("UserCard's render branch carries a tree with the dynamic child as an expression node", () => {
    const userCard =
      summaries.find((s) => s.identity.name === "UserCard") ??
      raise("UserCard summary not found");
    const renderTxn = userCard.transitions[1];
    expect(renderTxn.output.type).toBe("render");
    if (renderTxn.output.type !== "render") {
      throw new Error("expected render");
    }
    const root = renderTxn.output.root;
    expect(root).toBeDefined();
    expect(root?.type).toBe("element");
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    expect(root.tag).toBe("div");
    // `<div>{user.name}</div>`: one dynamic expression child carrying
    // the original source text.
    expect(root.children).toHaveLength(1);
    expect(root.children[0]).toEqual({
      type: "expression",
      sourceText: "user.name",
    });
  });

  it("Nav's fragment root contains two anchor elements with trimmed text children", () => {
    const nav =
      summaries.find((s) => s.identity.name === "Nav") ??
      raise("nav summary not found");
    const out = nav.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    expect(root.tag).toBe("Fragment");
    // Two child elements; whitespace-only text between them is stripped.
    const aTags = root.children.filter(
      (c) => c.type === "element" && c.tag === "a",
    );
    expect(aTags).toHaveLength(2);
    const first = aTags[0];
    if (first.type !== "element") {
      throw new Error("expected element");
    }
    expect(first.children).toEqual([{ type: "text", value: "Home" }]);
  });

  it("Counter's render tree mixes elements, text, and dynamic expressions", () => {
    const counter =
      summaries.find((s) => s.identity.name === "Counter") ??
      raise("counter summary not found");
    const out = counter.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    expect(root.tag).toBe("div");
    // <div> children: <span>{label}</span>, <button>...</button>
    const elementChildren = root.children.filter((c) => c.type === "element");
    expect(elementChildren).toHaveLength(2);
    const span = elementChildren[0];
    if (span.type !== "element") {
      throw new Error("expected element");
    }
    expect(span.tag).toBe("span");
    expect(span.children).toEqual([
      { type: "expression", sourceText: "label" },
    ]);
  });

  // -------------------------------------------------------------------
  // Phase 1.4: inline JSX conditionals
  // -------------------------------------------------------------------

  it("Conditional decomposes `{isLoading && <span/>}` into a conditional with a null else", () => {
    const conditional =
      summaries.find((s) => s.identity.name === "Conditional") ??
      raise("conditional summary not found");
    expect(conditional).toBeDefined();
    const out = conditional.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    const loadingBranch = root.children[0];
    expect(loadingBranch).toBeDefined();
    if (loadingBranch.type !== "conditional") {
      throw new Error("expected conditional for `&&` JSX child");
    }
    expect(loadingBranch.condition).toBe("isLoading");
    expect(loadingBranch.whenFalse).toBeNull();
    if (loadingBranch.whenTrue.type !== "element") {
      throw new Error("expected element `whenTrue`");
    }
    expect(loadingBranch.whenTrue.tag).toBe("span");
  });

  it("Conditional decomposes `{error ? <div/> : <div/>}` into a conditional with both branches", () => {
    const conditional =
      summaries.find((s) => s.identity.name === "Conditional") ??
      raise("conditional summary not found");
    const out = conditional.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    const errBranch = root.children[1];
    if (errBranch.type !== "conditional") {
      throw new Error("expected conditional for ternary JSX child");
    }
    expect(errBranch.condition).toBe("error");
    if (errBranch.whenTrue.type !== "element") {
      throw new Error("expected element `whenTrue`");
    }
    expect(errBranch.whenTrue.tag).toBe("div");
    if (errBranch.whenFalse?.type !== "element") {
      throw new Error("expected element `whenFalse`");
    }
    expect(errBranch.whenFalse.tag).toBe("div");
  });

  it("Conditional decomposes `{... ? <ul/> : null}` with a null else", () => {
    const conditional =
      summaries.find((s) => s.identity.name === "Conditional") ??
      raise("conditional summary not found");
    const out = conditional.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    const listBranch = root.children[2];
    if (listBranch.type !== "conditional") {
      throw new Error(
        "expected conditional for `items.length > 0 ? ... : null`",
      );
    }
    expect(listBranch.condition).toBe("items.length > 0");
    expect(listBranch.whenFalse).toBeNull();
    if (listBranch.whenTrue.type !== "element") {
      throw new Error("expected element `whenTrue`");
    }
    expect(listBranch.whenTrue.tag).toBe("ul");
  });

  // -------------------------------------------------------------------
  // Phase 1.5: event handlers as separate code units
  // -------------------------------------------------------------------

  it("Counter's inline onClick becomes its own handler code unit", () => {
    const handler =
      summaries.find((s) => s.identity.name === "Counter.button.onClick") ??
      raise("handler summary not found");
    expect(handler).toBeDefined();
    expect(handler?.kind).toBe("handler");
    const meta = handler.metadata?.react as
      | { kind: string; component: string }
      | undefined;
    expect(meta).toBeDefined();
    expect(meta?.kind).toBe("handler");
    expect(meta?.component).toBe("Counter");
    // The element and prop live in the summary name; the metadata
    // contains only what ReactMetadataSchema declares (#462).
    expect(meta).not.toHaveProperty("elementTag");
    expect(meta).not.toHaveProperty("propName");
  });

  it("Form's named handler uses the declaration's identifier", () => {
    const handler =
      summaries.find((s) => s.identity.name === "Form.handleSubmit") ??
      raise("handler summary not found");
    expect(handler).toBeDefined();
    expect(handler?.kind).toBe("handler");
    const meta = handler.metadata?.react as
      | { kind: string; component: string }
      | undefined;
    expect(meta?.kind).toBe("handler");
    expect(meta?.component).toBe("Form");
    expect(meta).not.toHaveProperty("localName");
  });

  it("Form disambiguates two inline onClick handlers on <button>", () => {
    const names = summaries
      .map((s) => s.identity.name)
      .filter((n) => n.startsWith("Form.button.onClick"))
      .sort();
    // Two anonymous button.onClick handlers → two #N-suffixed names;
    // the third button's `onClick={props.onDelete}` is a prop
    // delegation, not a locally-authored handler, so it is not
    // synthesized.
    expect(names).toEqual(["Form.button.onClick#0", "Form.button.onClick#1"]);
  });

  it("Form's unique input.onChange handler has no disambiguation suffix", () => {
    const handler =
      summaries.find((s) => s.identity.name === "Form.input.onChange") ??
      raise("handler summary not found");
    expect(handler).toBeDefined();
    expect(handler?.kind).toBe("handler");
  });

  it("RowBuilder's brace-free handler reports the record it hands back", () => {
    const handler =
      summaries.find((s) => s.identity.name === "RowBuilder.buildRow") ??
      raise("handler summary not found");
    expect(handler.transitions).toHaveLength(1);
    expect(handler.transitions[0].output).toMatchObject({
      type: "return",
      value: {
        type: "record",
        properties: {
          label: { type: "text" },
          open: { type: "ref" },
          kind: { type: "literal", value: "row" },
          editable: { type: "literal", value: true },
          weight: { type: "literal", value: 1 },
        },
      },
    });
  });

  it("RowBuilder's brace-free handler written for the side effect still reports its return", () => {
    const handler =
      summaries.find((s) => s.identity.name === "RowBuilder.dismiss") ??
      raise("handler summary not found");
    expect(handler.transitions).toHaveLength(1);
    expect(handler.transitions[0].output).toMatchObject({ type: "return" });
  });

  it("does not synthesize handlers for prop-delegating onClick refs", () => {
    const propDelegated = summaries.filter(
      (s) =>
        s.kind === "handler" &&
        (s.metadata?.react as { propName?: string } | undefined)?.propName ===
          "onClick" &&
        s.identity.name.includes("onDelete"),
    );
    expect(propDelegated).toHaveLength(0);
  });

  it("gives a handler memoized with useCallback, and one written in parentheses, a unit of its own", () => {
    const handlerNames = summaries
      .filter((s) => s.location.file.match(/(saveBar|toast)\.tsx$/) !== null)
      .filter((s) => s.kind === "handler")
      .map((s) => s.identity.name);
    expect(handlerNames).toEqual(["SaveBar.save", "Toast.button.onClick"]);
  });

  // -------------------------------------------------------------------
  // Phase 1.7: useEffect bodies as code units
  // -------------------------------------------------------------------

  it("synthesizes one summary per useEffect call, indexed in source order", () => {
    const effects = summaries.filter(
      (s) =>
        (s.metadata?.react as { kind?: string } | undefined)?.kind === "effect",
    );
    const names = effects.map((s) => s.identity.name).sort();
    expect(names).toEqual([
      "EffectyComponent.effect#0",
      "EffectyComponent.effect#1",
      "EffectyComponent.effect#2",
      "Ticker.effect#0",
      "Ticker.effect#1",
      "Ticker.effect#2",
    ]);
  });

  it("reads an effect's callback and dependency list through parentheses and casts", () => {
    const deps = ["Ticker.effect#0", "Ticker.effect#1", "Ticker.effect#2"].map(
      (name) =>
        (
          summaries.find((s) => s.identity.name === name)?.metadata?.react as
            | { deps?: unknown }
            | undefined
        )?.deps,
    );
    expect(deps).toEqual([["symbols"], ["interval"], []]);
  });

  it("useEffect summaries record their dependency arrays in metadata", () => {
    type EffectMeta = {
      kind: string;
      component: string;
      index: number;
      deps: string[] | null;
    };
    const first =
      summaries.find((s) => s.identity.name === "EffectyComponent.effect#0") ??
      raise("first summary not found");
    const firstMeta = first.metadata?.react as EffectMeta | undefined;
    expect(firstMeta?.deps).toEqual([]);

    const second =
      summaries.find((s) => s.identity.name === "EffectyComponent.effect#1") ??
      raise("second summary not found");
    const secondMeta = second.metadata?.react as EffectMeta | undefined;
    expect(secondMeta?.deps).toEqual(["userId"]);

    const third =
      summaries.find((s) => s.identity.name === "EffectyComponent.effect#2") ??
      raise("third summary not found");
    const thirdMeta = third.metadata?.react as EffectMeta | undefined;
    // No deps argument → every-render semantics. Represented as null
    // (distinct from `[]` which means mount-only).
    expect(thirdMeta?.deps).toBeNull();
  });

  it("useEffect summaries are handler-kind with react boundary binding", () => {
    const effect =
      summaries.find((s) => s.identity.name === "EffectyComponent.effect#0") ??
      raise("effect summary not found");
    expect(effect?.kind).toBe("handler");
    expect(effect?.identity.boundaryBinding?.recognition).toBe("react");
    // React uses the "in-process" transport class: no network hop.
    expect(effect?.identity.boundaryBinding?.transport).toBe("in-process");
  });

  it("handler summaries carry a react boundary binding", () => {
    const handler =
      summaries.find((s) => s.identity.name === "Counter.button.onClick") ??
      raise("handler summary not found");
    expect(handler?.identity.boundaryBinding?.recognition).toBe("react");
    expect(handler?.identity.boundaryBinding?.transport).toBe("in-process");
  });

  // -------------------------------------------------------------------
  // Phase 1.5b: effect-body capture + fall-through terminals
  // -------------------------------------------------------------------

  it("Counter's onClick handler has a default transition (fall-through)", () => {
    // Counter's onClick body does side-effect work and falls off the
    // end: no explicit return. Without the fall-through opt-in, this
    // would show up with `transitions: []`.
    const handler =
      summaries.find((s) => s.identity.name === "Counter.button.onClick") ??
      raise("handler summary not found");
    expect(handler?.transitions.length).toBeGreaterThan(0);
    const defaultTxn = handler.transitions.find((t) => t.isDefault);
    expect(defaultTxn).toBeDefined();
  });

  it("Counter's onClick handler carries `setCount` and `onChange` as invocation effects", () => {
    const handler =
      summaries.find((s) => s.identity.name === "Counter.button.onClick") ??
      raise("handler summary not found");
    const defaultTxn =
      handler.transitions.find((t) => t.isDefault) ??
      raise("default transition missing");
    const callees = defaultTxn.effects
      .filter((e) => e.type === "invocation")
      .map((e) => (e.type === "invocation" ? e.callee : null))
      .filter((s): s is string => s !== null);
    expect(callees).toContain("setCount");
    expect(callees).toContain("onChange");
  });

  it("EffectyComponent's useEffect#0 body carries setValue as an invocation effect", () => {
    const effect =
      summaries.find((s) => s.identity.name === "EffectyComponent.effect#0") ??
      raise("effect summary not found");
    const defaultTxn =
      effect.transitions.find((t) => t.isDefault) ??
      raise("default transition missing");
    const callees = defaultTxn.effects
      .filter((e) => e.type === "invocation")
      .map((e) => (e.type === "invocation" ? e.callee : null));
    expect(callees).toContain("setValue");
  });

  // -------------------------------------------------------------------
  // Phase 1.6b: JSX attributes on render-tree element nodes
  // -------------------------------------------------------------------

  it("Counter's button element carries type and onClick attrs on its render node", () => {
    const counter =
      summaries.find((s) => s.identity.name === "Counter") ??
      raise("counter summary not found");
    const out = counter.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    const button = root.children.find(
      (c) => c.type === "element" && c.tag === "button",
    );
    if (button?.type !== "element") {
      throw new Error("expected button element");
    }
    expect(button.attrs).toBeDefined();
    // String-literal attribute keeps its quotes: raw source text.
    expect(button.attrs?.type).toBe('"button"');
    // Expression attribute keeps the full expression source text, so
    // downstream matchers can resolve it to a handler summary name
    // using the React pack's naming rule.
    expect(button.attrs?.onClick).toContain("setCount");
    expect(button.attrs?.onClick).toContain("onChange");
  });

  it("UserCard's div element omits attrs entirely when empty", () => {
    const userCard =
      summaries.find((s) => s.identity.name === "UserCard") ??
      raise("userCard summary not found");
    // UserCard returns `<div>{user.name}</div>`: no attrs.
    const renderTxn = userCard.transitions[1];
    const out = renderTxn.output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    expect(root.tag).toBe("div");
    expect(root.attrs).toBeUndefined();
  });

  it("Form's form element carries onSubmit attr referencing the local handler", () => {
    const form =
      summaries.find((s) => s.identity.name === "Form") ??
      raise("form summary not found");
    const out = form.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    expect(root.tag).toBe("form");
    // A named identifier reference. The React pack's naming rule maps this to
    // `Form.handleSubmit` through subUnits. Here we check that the tree keeps
    // the raw identifier for consumers to resolve.
    expect(root.attrs?.onSubmit).toBe("handleSubmit");
  });

  it("Greeting's single-element render tree has text and expression children", () => {
    const greeting =
      summaries.find((s) => s.identity.name === "Greeting") ??
      raise("greeting summary not found");
    const out = greeting.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    expect(root.tag).toBe("div");
    // Order preserved: "Hello," text, then {props.name} expression.
    expect(root.children[0]).toEqual({ type: "text", value: "Hello," });
    expect(root.children[1]).toEqual({
      type: "expression",
      sourceText: "props.name",
    });
  });
});

// ---------------------------------------------------------------------------
// A component reached through more than one module
// ---------------------------------------------------------------------------

async function summariesOf(
  files: Record<string, string>,
): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  for (const [filePath, contents] of Object.entries(files)) {
    project.createSourceFile(filePath, contents);
  }
  const adapter = createTypeScriptAdapter({
    project,
    frameworks: [reactFramework()],
  });
  return await adapter.extractAll();
}

describe("reactFramework, a captured value handed to the setter useState returns", () => {
  it("keeps it as state, where a call suss can't read leaves it unresolved", async () => {
    const summaries = await summariesOf({
      "/src/panel.tsx": `
        import { useRef, useState } from "react";
        import { send } from "some-library";
        export function Panel() {
          const latest = useRef<{ id: string } | null>(null);
          const other = useRef<{ id: string } | null>(null);
          const [, setLabel] = useState<{ id: string } | null>(null);
          const onClick = () => {
            setLabel(latest.current);
            send(other.current);
            if (latest.current?.id === "x") { return; }
            if (other.current?.id === "x") { return; }
          };
          return <button onClick={onClick}>Go</button>;
        }
      `,
    });
    const conditions = JSON.stringify(
      summaries
        .find((s) => s.identity.name === "Panel.onClick")
        ?.transitions.flatMap((t) => t.conditions),
    );

    expect(conditions).toContain('{"type":"state","name":"latest"}');
    expect(conditions).toContain('{"type":"unresolved","sourceText":"other"}');
  });
});

describe("reactFramework, a handler handed to an element by name", () => {
  it("takes the function useCallback was handed, and the render no longer reads its calls", async () => {
    const summaries = await summariesOf({
      "/src/save.tsx": `
        import { useCallback } from "react";
        export function SaveBar({ onSave }: { onSave: () => void }) {
          const save = useCallback(() => onSave(), [onSave]);
          return <button onClick={save}>Save</button>;
        }
      `,
    });
    const calls = (name: string) =>
      (summaries.find((s) => s.identity.name === name)?.transitions ?? [])
        .flatMap((transition) => transition.effects)
        .flatMap((effect) =>
          effect.type === "invocation" ? [effect.callee] : [],
        );

    expect(calls("SaveBar.save")).toEqual(["onSave"]);
    expect(calls("SaveBar")).not.toContain("onSave");
  });

  it("leaves out a function declared outside the component and a prop name with a non-ASCII capital", async () => {
    const summaries = await summariesOf({
      "/src/panel.tsx": `
        function outside() {}
        export function Panel() {
          return <div onClick={outside} onÉvent={() => outside()} />;
        }
      `,
    });

    expect(
      summaries.filter((s) => s.kind === "handler").map((s) => s.identity.name),
    ).toEqual([]);
  });
});

describe("reactFramework, the props a component's handlers and effects use", () => {
  it("records them on the handler's and the effect's own summaries", async () => {
    const summaries = await summariesOf({
      "/src/swatch.tsx": `
        import { useEffect } from "react";
        type SwatchProps = { color: string; onChange: (c: string) => void; width: number; label: string };
        export function Swatch({ color, onChange, width, label }: SwatchProps) {
          useEffect(() => {
            document.title = label;
          });
          return <button onClick={() => onChange("red")}>{color}</button>;
        }
      `,
    });
    const readsOf = (name: string) =>
      summaries
        .find((s) => s.identity.name === name)
        ?.inputReads?.map((read) => read.input);
    expect(readsOf("Swatch")).toEqual(["color"]);
    expect(readsOf("Swatch.effect#0")).toEqual(["label"]);
    expect(readsOf("Swatch.button.onClick")).toEqual(["onChange"]);
  });
});

describe("reactFramework, an effect written off the React import", () => {
  const EFFECT_BODY = `(() => {
            document.title = label;
          }, [label])`;

  it.each([
    ["a default import", `import React from "react";`, "React.useEffect"],
    [
      "a namespace import",
      `import * as React from "react";`,
      "React.useEffect",
    ],
    ["an alias", `import { useEffect as useMount } from "react";`, "useMount"],
  ])(
    "gives %s its own unit, as a bare useEffect gets",
    async (_, line, call) => {
      const summaries = await summariesOf({
        "/src/title.tsx": `
        ${line}
        export function Title({ label }: { label: string }) {
          ${call}${EFFECT_BODY};
          return <h1>{label}</h1>;
        }
      `,
      });

      const effect = summaries.find(
        (s) => s.identity.name === "Title.effect#0",
      );
      expect(effect?.metadata?.react).toMatchObject({
        kind: "effect",
        deps: ["label"],
      });
      expect(effect?.inputReads?.map((read) => read.input)).toEqual(["label"]);
    },
  );

  it.each([
    ["Preact's hook", `import { useEffect } from "preact/hooks";`],
    ["a project's own function", `import { useEffect } from "./lifecycle";`],
    ["a name nothing imports", ""],
  ])("gives no unit to a useEffect that is %s", async (_, line) => {
    const summaries = await summariesOf({
      "/src/lifecycle.ts":
        "export function useEffect(run: () => void, deps: unknown[]) { run(); }",
      "/src/title.tsx": `
        ${line}
        export function Title({ label }: { label: string }) {
          useEffect${EFFECT_BODY};
          return <h1>{label}</h1>;
        }
      `,
    });

    expect(summaries.map((s) => s.identity.name)).not.toContain(
      "Title.effect#0",
    );
  });

  it("gives a unit to a useEffect a project barrel re-exports from React", async () => {
    const summaries = await summariesOf({
      "/src/hooks.ts": `export { useEffect } from "react";`,
      "/src/title.tsx": `
        import { useEffect } from "./hooks";
        export function Title({ label }: { label: string }) {
          useEffect${EFFECT_BODY};
          return <h1>{label}</h1>;
        }
      `,
    });

    expect(summaries.map((s) => s.identity.name)).toContain("Title.effect#0");
  });
});

const PANEL_SOURCE = `
export function Panel() {
  return <div/>;
}
`;

describe("reactFramework, a component a barrel re-exports", () => {
  it("summarizes it once, where it is written", async () => {
    const summaries = await summariesOf({
      "/src/Panel.tsx": PANEL_SOURCE,
      "/src/index.ts": `export { Panel } from "./Panel.js";\n`,
    });

    const panels = summaries.filter((s) => s.identity.name === "Panel");
    expect(panels).toHaveLength(1);
    expect(panels[0].location.file).toContain("Panel.tsx");
  });

  it("summarizes it once however many barrels name it", async () => {
    const summaries = await summariesOf({
      "/src/Panel.tsx": PANEL_SOURCE,
      "/src/index.ts": `export { Panel } from "./Panel.js";\n`,
      "/src/all.ts": `export { Panel } from "./Panel.js";\n`,
    });

    expect(summaries.filter((s) => s.identity.name === "Panel")).toHaveLength(
      1,
    );
  });

  it("keeps two components that happen to share a name", async () => {
    const summaries = await summariesOf({
      "/src/left/Panel.tsx": PANEL_SOURCE,
      "/src/right/Panel.tsx": PANEL_SOURCE,
    });

    expect(summaries.filter((s) => s.identity.name === "Panel")).toHaveLength(
      2,
    );
  });
});

describe("reactFramework, the exports that are components", () => {
  /** Each component as its name and the start of the function it is on. */
  async function componentsOf(
    source: string,
    file = "/src/parts.tsx",
  ): Promise<string[][]> {
    const summaries = await summariesOf({ [file]: source });
    return summaries
      .filter((summary) => summary.kind === "component")
      .map((summary) => [
        summary.identity.name,
        String(summary.location.range.start),
      ]);
  }

  it("takes a capitalised export that returns JSX, and leaves out a lowercase one and one that returns none", async () => {
    expect(
      await componentsOf(`
        export function Widget() { return <div />; }
        export const renderRow = (item: string) => <li>{item}</li>;
        export function BuildConfig() { return { strict: true }; }
        export default function Page() { return <main />; }
      `),
    ).toEqual([
      ["Widget", "2"],
      ["Page", "5"],
    ]);
  });

  it.each([
    "/src/Widget.stories.tsx",
    "/src/Widget.test.tsx",
    "/src/Widget.spec.ts",
  ])("leaves out the exports of %s", async (file) => {
    expect(
      await componentsOf("export function Widget() { return <div />; }", file),
    ).toEqual([]);
  });

  it("reads a wrapper call under a cast as the component it wraps", async () => {
    expect(
      await componentsOf(`
        import { forwardRef } from "react";
        function PickerInner() {
          return <select />;
        }
        export const Picker = forwardRef(PickerInner) as <T>(props: T) => JSX.Element;
      `),
    ).toEqual([["Picker", "3"]]);
  });

  it("reads a JSX return under a cast", async () => {
    expect(
      await componentsOf(`
        export function Badge() {
          return (<span />) as JSX.Element;
        }
      `),
    ).toEqual([["Badge", "2"]]);
  });

  it("reads each export a project factory makes as the component it gives back, once", async () => {
    expect(
      await componentsOf(`
        import { forwardRef } from "react";
        function styledDiv(className: string) {
          return forwardRef((props, ref) => <div ref={ref} className={className} />);
        }
        export const Label = styledDiv("label");
        export const Icon = styledDiv("icon");
      `),
    ).toEqual([["Label", "4"]]);
  });
});

describe("reactFramework, where a rendered component is declared", () => {
  /** The target of each element `Page` renders, by its tag. */
  async function targetsOf(
    files: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const summaries = await summariesOf(files);
    const page = summaries.find((summary) => summary.identity.name === "Page");
    const output = page?.transitions[0]?.output;
    const root = output?.type === "render" ? output.root : undefined;
    const children = root?.type === "element" ? root.children : [];
    return Object.fromEntries(
      children.flatMap((child) =>
        child.type === "element" ? [[child.tag, child.target ?? null]] : [],
      ),
    );
  }

  it("follows a tag through forwardRef and memo to the function, under the name the wrapper is declared as", async () => {
    expect(
      await targetsOf({
        "/src/fields.tsx": `
          import { forwardRef, memo } from "react";
          function TextInputInner(props: { label: string }, ref: unknown) {
            return <input aria-label={props.label} />;
          }
          export const TextInput = forwardRef(TextInputInner);
          export const Divider = memo(() => <hr />);
        `,
        "/src/page.tsx": `
          import { TextInput as Field, Divider } from "./fields";
          export function Page() {
            return <form><Field label="Name" /><Divider /></form>;
          }
        `,
      }),
    ).toEqual({
      Field: { file: "/src/fields.tsx", name: "TextInput" },
      Divider: { file: "/src/fields.tsx", name: "Divider" },
    });
  });

  it("gives a target in a component written as an arrow that returns its JSX directly", async () => {
    expect(
      await targetsOf({
        "/src/page.tsx": `
          const Toggle = ({ label }: { label: string }) => <label>{label}</label>;
          export const Page = () => (
            <div><Toggle label="Dark mode" /></div>
          );
        `,
      }),
    ).toEqual({ Toggle: { file: "/src/page.tsx", name: "Toggle" } });
  });

  it("names a component declared with no name of its own by the tag", async () => {
    expect(
      await targetsOf({
        "/src/banner.tsx": "export default function () { return <p />; }",
        "/src/page.tsx": `
          import Banner from "./banner";
          export function Page() {
            return <main><Banner /></main>;
          }
        `,
      }),
    ).toEqual({ Banner: { file: "/src/banner.tsx", name: "Banner" } });
  });

  it("gives no target for a component with no body or one a library declares", async () => {
    expect(
      await targetsOf({
        "/src/page.tsx": `
          import { Tooltip } from "some-ui-library";
          declare function Shell(props: { title: string }): JSX.Element;
          export function Page() {
            return <main><Tooltip /><Shell title="x" /><div /></main>;
          }
        `,
      }),
    ).toEqual({ Tooltip: null, Shell: null, div: null });
  });

  it("gives each element its own binding's target when two files declare a component of the same name", async () => {
    const summaries = await summariesOf({
      "/src/left.tsx": `
        const Badge = () => <b />;
        export function Left() {
          return <div><Badge /><Badge /></div>;
        }
      `,
      "/src/right.tsx": `
        function Badge() { return <i />; }
        export function Right() {
          return <div><Badge /></div>;
        }
      `,
    });
    const targets = (name: string) => {
      const output = summaries.find((s) => s.identity.name === name)
        ?.transitions[0]?.output;
      const root = output?.type === "render" ? output.root : undefined;
      return (root?.type === "element" ? root.children : []).map((child) =>
        child.type === "element" ? child.target : undefined,
      );
    };
    expect(targets("Left")).toEqual([
      { file: "/src/left.tsx", name: "Badge" },
      { file: "/src/left.tsx", name: "Badge" },
    ]);
    expect(targets("Right")).toEqual([
      { file: "/src/right.tsx", name: "Badge" },
    ]);
  });
});

describe("destructured prop roles", () => {
  it("keeps the passed name as the role through a rename and marks a rest", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app/chip.tsx",
      `
      export function Chip({
        label,
        totalCount: _totalCount,
        "aria-label": ariaLabel,
        ...rest
      }: { label: string; totalCount: number; "aria-label": string } & Record<
        string,
        unknown
      >) {
        return <span {...rest}>{label}{String(_totalCount)}</span>;
      }
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [reactFramework()],
    });
    const summaries = await adapter.extractAll();
    const chip = summaries.find((one) => one.identity.name === "Chip");
    expect(
      chip?.inputs.flatMap((input) =>
        input.type === "parameter" ? [[input.name, input.role]] : [],
      ),
    ).toEqual([
      ["label", "label"],
      ["_totalCount", "totalCount"],
      ["ariaLabel", "aria-label"],
      ["rest", "rest"],
    ]);
  });
});

describe("root discovery", () => {
  const DOM_TYPES: Readonly<Record<string, string>> = {
    "/node_modules/react-dom/package.json": JSON.stringify({
      name: "react-dom",
      types: "index.d.ts",
    }),
    "/node_modules/react-dom/index.d.ts": `
      declare const ReactDOM: {
        render(el: unknown, node: unknown): void;
        hydrate(el: unknown, node: unknown): void;
      };
      export default ReactDOM;
      export declare function render(el: unknown, node: unknown): void;
      export declare function hydrate(el: unknown, node: unknown): void;
    `,
    "/node_modules/react-dom/client/package.json": JSON.stringify({
      name: "react-dom-client",
      types: "index.d.ts",
    }),
    "/node_modules/react-dom/client/index.d.ts": `
      export declare function createRoot(el: unknown): { render(node: unknown): void };
      export declare function hydrateRoot(el: unknown, node: unknown): { render(node: unknown): void };
      declare const client: { createRoot: typeof createRoot; hydrateRoot: typeof hydrateRoot };
      export default client;
    `,
  };

  async function extractFiles(
    files: Record<string, string>,
  ): Promise<BehavioralSummary[]> {
    const project = createTestProject();
    for (const [file, text] of Object.entries({ ...DOM_TYPES, ...files })) {
      project.createSourceFile(file, text);
    }
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [reactFramework()],
    });
    return await adapter.extractAll();
  }

  it("discovers the component a createRoot boot renders, exported or not", async () => {
    const summaries = await extractFiles({
      "/app/main.tsx": `
        import { createRoot } from "react-dom/client";

        function App() {
          return <div>hello</div>;
        }

        createRoot(document.getElementById("root")).render(<App />);
      `,
    });

    const app = summaries.find((one) => one.identity.name === "App");
    expect(app).toBeDefined();
    expect(app?.kind).toBe("component");
  });

  it("follows the boot into an imported component", async () => {
    const summaries = await extractFiles({
      "/app/app.tsx": `
        const App = () => <div>hi</div>;
        export default App;
      `,
      "/app/main.tsx": `
        import { createRoot } from "react-dom/client";
        import App from "./app";

        createRoot(document.getElementById("root")).render(<App />);
      `,
    });

    expect(
      summaries.some(
        (one) => one.identity.name === "App" && one.kind === "component",
      ),
    ).toBe(true);
  });

  it("reads the ReactDOM.render form through a default import", async () => {
    const summaries = await extractFiles({
      "/app/legacy.tsx": `
        import ReactDOM from "react-dom";

        function Legacy() {
          return <p>old</p>;
        }

        ReactDOM.render(<Legacy />, document.getElementById("root"));
      `,
    });

    expect(summaries.some((one) => one.identity.name === "Legacy")).toBe(true);
  });

  it("leaves a render call from an unrelated module alone", async () => {
    const summaries = await extractFiles({
      "/app/other.tsx": `
        import { createRoot } from "./ownLib";

        function NotBooted() {
          return <p>no</p>;
        }

        createRoot("x").render(<NotBooted />);
      `,
      "/app/ownLib.ts": `
        export function createRoot(x: string) {
          return { render(node: unknown) {} };
        }
      `,
    });

    expect(
      summaries.some(
        (one) => one.identity.name === "NotBooted" && one.kind === "component",
      ),
    ).toBe(false);
  });

  it.each([
    [
      "a boot inside a function",
      `import { createRoot } from "react-dom/client";
       function mount() { createRoot(document.body).render(<Root />); }`,
      "Root",
    ],
    [
      "createRoot read off the default import",
      `import ReactDOM from "react-dom/client";
       ReactDOM.createRoot(document.body).render(<Root />);`,
      "Root",
    ],
    [
      "a root kept in a variable",
      `import { createRoot } from "react-dom/client";
       const root = createRoot(document.body);
       root.render(<Root />);`,
      "Root",
    ],
    [
      "hydrateRoot, which takes the element second",
      `import { hydrateRoot } from "react-dom/client";
       hydrateRoot(document, <Root />);`,
      "Root",
    ],
    [
      "React 17's hydrate off the default import",
      `import ReactDOM from "react-dom";
       ReactDOM.hydrate(<Root />, document.body);`,
      "Root",
    ],
    [
      "render imported by name",
      `import { render } from "react-dom";
       render(<Root />, document.body);`,
      "Root",
    ],
    [
      "a root wrapped in memo",
      `import { memo } from "react";
       import { createRoot } from "react-dom/client";
       const Memoized = memo(() => <main />);
       createRoot(document.body).render(<Memoized />);`,
      "Memoized",
    ],
    [
      "a root written as a member",
      `import { createRoot } from "react-dom/client";
       const Shell = { Root };
       createRoot(document.body).render(<Shell.Root />);`,
      "Shell.Root",
    ],
  ])("finds the root of %s, named by its tag", async (_, boot, name) => {
    const summaries = await extractFiles({
      "/app/main.tsx": `function Root() { return <main />; }\n${boot}`,
    });

    expect(
      summaries
        .filter((one) => one.kind === "component")
        .map((one) => one.identity.name),
    ).toEqual([name]);
  });
});

describe("a function React hands back unchanged", () => {
  /** The callees Page stopped at, and the functions the closure reached. */
  async function walkFromPage(source: string) {
    const summaries = await summariesOf({ "/app/page.tsx": source });
    const page = summaries.find((one) => one.identity.name === "Page");
    return {
      stops: (page?.gaps ?? []).flatMap((gap) =>
        gap.type === "unfollowedCall" ? [gap.callee] : [],
      ),
      reached: summaries
        .filter(
          (one) => one.identity.boundaryBinding?.recognition === "reachable",
        )
        .map((one) => one.identity.name),
    };
  }

  it("follows a callback useCallback wrapped, through the hook that returns it", async () => {
    const { stops, reached } = await walkFromPage(`
      import { useCallback } from "react";
      function useSaveOrder() {
        return useCallback(() => persistOrder("orders"), []);
      }
      function persistOrder(table: string) { return table; }
      export function Page() {
        const saveOrder = useSaveOrder();
        saveOrder();
        return <div/>;
      }
    `);

    expect(stops).toEqual([]);
    expect(reached).toContain("persistOrder");
  });

  it("follows a component memo and forwardRef wrapped, through the namespace spelling too", async () => {
    const { stops, reached } = await walkFromPage(`
      import React, { forwardRef } from "react";
      function ReportCardInner() { return <section/>; }
      const ReportCard = React.memo(forwardRef(ReportCardInner));
      export function Page() {
        return <div><ReportCard/></div>;
      }
    `);

    expect(stops).toEqual([]);
    expect(reached).toContain("ReportCardInner");
  });
});
