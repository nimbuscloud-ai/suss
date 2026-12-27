/** How many clients pass their options into the circle of functions. */
export const CIRCLE_CLIENTS = 12;

/**
 * How many functions call each other in a circle at size `n`. A question
 * about one of their parameters needs a row for each pair of functions,
 * so the number of functions grows with the square root of `n`.
 */
export function circleSize(n: number, atOne: number): number {
  return Math.ceil(atOne * Math.sqrt(n));
}
