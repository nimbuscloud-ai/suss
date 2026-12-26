import { constant } from "@suss/datalog";

/** A step to the value x is written as. */
export const VALUE_STEP = constant("value");

/** A step from an instance to the class it is one of. */
export const INSTANCE_STEP = constant("instance");

/** A step to what running the call x is handed back. */
export const RESULT_STEP = constant("result");
