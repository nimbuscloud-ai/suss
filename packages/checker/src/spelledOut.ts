/**
 * A summary with its named types put back into its shapes.
 *
 * An extract writes a named type once and refers to it by name after
 * that, which keeps the file from growing by a megabyte of repeated
 * expansion. Comparing two refs only tells you whether the names match,
 * and a check needs to compare the shapes, so the definitions go back
 * in before anything compares them.
 *
 * The summary passed in is left unchanged, and the shapes returned are
 * new objects.
 */

import { withDefinitionsInlined } from "@suss/ir-core";

import type { BehavioralSummary, TypeShape } from "@suss/behavioral-ir";

const extractedFrom = new WeakMap<BehavioralSummary, BehavioralSummary>();

/** A summary whose shapes spell out every type it refers to by name. */
export function summaryWithDefinitionsInlined(
  summary: BehavioralSummary,
): BehavioralSummary {
  const definitions = summary.definitions;
  if (definitions === undefined) {
    return summary;
  }
  const spellOut = (shape: TypeShape): TypeShape =>
    withDefinitionsInlined(shape, definitions);

  const spelledOut: BehavioralSummary = {
    ...summary,
    inputs: summary.inputs.map((input) =>
      "shape" in input && input.shape !== null
        ? { ...input, shape: spellOut(input.shape) }
        : input,
    ),
    transitions: summary.transitions.map((transition) => ({
      ...transition,
      ...(transition.expectedInput === undefined
        ? {}
        : { expectedInput: spellOut(transition.expectedInput) }),
      output: outputSpelledOut(transition.output, spellOut),
      effects: transition.effects.map((effect) =>
        effectSpelledOut(effect, spellOut),
      ),
    })),
  };
  return keepingExtracted(spelledOut, summary);
}

/**
 * The summary a spelled-out one was made from, whose refs still say
 * which definition each part of a shape is. Any other summary is its own.
 */
export function asExtracted(summary: BehavioralSummary): BehavioralSummary {
  return extractedFrom.get(summary) ?? summary;
}

/**
 * `made`, with `asExtracted` giving back the same summary for it as for
 * `from`. A step that makes a new summary from a spelled-out one passes
 * its result through here, or the checks that read a key's definition
 * lose track of it. `from` may itself be spelled out, any number of times.
 */
export function keepingExtracted(
  made: BehavioralSummary,
  from: BehavioralSummary,
): BehavioralSummary {
  extractedFrom.set(made, asExtracted(from));
  return made;
}

/** An interaction's response shape can refer to named types too. */
function effectSpelledOut(
  effect: BehavioralSummary["transitions"][number]["effects"][number],
  spellOut: (shape: TypeShape) => TypeShape,
): BehavioralSummary["transitions"][number]["effects"][number] {
  if (
    effect.type === "interaction" &&
    "responseShape" in effect.interaction &&
    effect.interaction.responseShape !== undefined
  ) {
    return {
      ...effect,
      interaction: {
        ...effect.interaction,
        responseShape: spellOut(effect.interaction.responseShape),
      },
    };
  }
  return effect;
}

function outputSpelledOut(
  output: BehavioralSummary["transitions"][number]["output"],
  spellOut: (shape: TypeShape) => TypeShape,
): BehavioralSummary["transitions"][number]["output"] {
  if (output.type === "response") {
    return output.body === null
      ? output
      : { ...output, body: spellOut(output.body) };
  }
  if (output.type === "emit") {
    return output.payload === undefined
      ? output
      : { ...output, payload: spellOut(output.payload) };
  }
  if (output.type === "return") {
    return output.value === null
      ? output
      : { ...output, value: spellOut(output.value) };
  }
  return output;
}
