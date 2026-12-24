/**
 * Ends the read of a function that calls itself more than once in what it
 * returns, such as one that copies a binary tree.
 *
 * Reading a shape follows a call into its function. When a function calls
 * itself once, that goes around until the depth limit stops it. With two
 * calls every round doubles the work, and the shape too, so it would never
 * end. The first read notices that and gives up. The second one leaves
 * every call that leads back to the checker.
 *
 * A function that calls itself once is read as if this weren't here.
 */

import type { TypeShape } from "@suss/behavioral-ir";
import type { Node } from "ts-morph";

type Shape = TypeShape | null;

/** What a read gives for an expression it stops at. Its caller compares by identity. */
export const LEADS_BACK: TypeShape = { type: "unknown" };

/** How often each expression is being read right now. */
const reading = new Map<Node, number>();
/** The ones where a round has ended while an earlier one goes on. */
const wentAround = new Set<Node>();
let isDoubling = false;

let isStopping = false;
let timesStopped = 0;
/** What the second read got for an expression that leads back to one being read. */
const kept = new Map<Node, Shape>();

/** Reads the shape of an expression, and starts over when the first read gave up. */
export function readFromTheTop(read: () => Shape): Shape {
  if (reading.size > 0) {
    return read();
  }
  isDoubling = false;
  const shape = read();
  if (!isDoubling) {
    return shape;
  }

  isDoubling = false;
  isStopping = true;
  try {
    return read();
  } finally {
    isStopping = false;
    kept.clear();
  }
}

/** Reads one expression on the way, or gives `LEADS_BACK` where the read has to end. */
export function readOnTheWay(node: Node, read: () => Shape): Shape {
  const round = reading.get(node) ?? 0;
  if (isStopping) {
    return round > 0 ? stopped(LEADS_BACK) : readOnce(node, read);
  }

  isDoubling ||= round > 0 && wentAround.has(node);
  return isDoubling ? LEADS_BACK : during(node, round, read);
}

/** Many functions that call each other lead back in many ways, so what one of them came to is kept. */
function readOnce(node: Node, read: () => Shape): Shape {
  const known = kept.get(node);
  if (known !== undefined) {
    return stopped(known);
  }
  const before = timesStopped;
  const shape = during(node, 0, read);
  if (timesStopped > before) {
    kept.set(node, shape);
  }
  return shape;
}

function stopped(shape: Shape): Shape {
  timesStopped += 1;
  return shape;
}

function during(node: Node, round: number, read: () => Shape): Shape {
  reading.set(node, round + 1);
  try {
    return read();
  } finally {
    leave(node, round);
  }
}

function leave(node: Node, round: number): void {
  if (round > 0) {
    reading.set(node, round);
    wentAround.add(node);
    return;
  }
  reading.delete(node);
  wentAround.delete(node);
}
