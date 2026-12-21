/**
 * The CLI's cross-language tests whose Go copy reads a unit's summary or
 * the environment, which Go does not build yet. Each describe is named
 * for the CLI test it copies, and each todo says which step of the Go
 * track makes it run. The step that lands one writes its body in a file
 * of its own beside the others here, named the way the CLI's is.
 */

import { describe, it } from "vitest";

const L7_UNITS = "L7, which turns what a pack finds into units";
const L8_RESPONSES = "L8, which reads terminals and decoded request bodies";
const L9_CLIENTS = "L9, which builds client units from request claims";
const L10_ENVIRONMENT = "L10, which builds os.Getenv and the streams in";
const L11_TESTS = "L11, which counts test code apart";

describe("runtimeReadLanguages", () => {
  it.todo(
    `reads os.Getenv, os.LookupEnv and a helper's key the way the other languages read theirs (${L10_ENVIRONMENT})`,
  );
  it.todo(
    `reads a key the program works out, and says what it comes from (${L10_ENVIRONMENT})`,
  );
  it.todo(`reads a getter's key and fallback (${L10_ENVIRONMENT})`);
  it.todo(
    `says what a site reads before asking whether the program copes (${L10_ENVIRONMENT})`,
  );
});

describe("schemaReadLanguages", () => {
  it.todo(
    `reads a schema parsed against the environment, handed it, through a parameter and through a helper (${L10_ENVIRONMENT})`,
  );
});

describe("streamWriteLanguages", () => {
  it.todo(
    `reads a direct write to os.Stdout, a write of a JSON encoding, and a write through a parameter a caller passes a stream to (${L10_ENVIRONMENT})`,
  );
  it.todo(
    `writes only when the call passes an argument, when the method says so (${L10_ENVIRONMENT})`,
  );
});

describe("urlPartUnreadLanguages", () => {
  it.todo(
    `marks a request whose base the deployment sets through os.Getenv, every way the base reaches the call, and leaves a relative URL unmarked (${L9_CLIENTS}, and ${L10_ENVIRONMENT})`,
  );
  it.todo(
    `marks each relative call on a client with no base of its own (${L9_CLIENTS})`,
  );
});

describe("declaredCallbackLanguages", () => {
  it.todo(
    `records the schedule, claims the callback and puts its call and its read of the environment on the claim (${L7_UNITS}, and ${L10_ENVIRONMENT})`,
  );
  it.todo(
    `records nothing on the parent, numbers its claims in the parent and reads the metadata the link declares (${L7_UNITS})`,
  );
});

describe("declaredTimerLanguages", () => {
  it.todo(
    `records each call with its delay, claims the func literal with its metadata, and reads a method value as a callback it cannot read (${L7_UNITS})`,
  );
});

describe("messageReceiveLanguages", () => {
  it.todo(
    `reads the loop over the records, the callback, and the helper whose parameter is typed as the record (${L7_UNITS}, and ${L8_RESPONSES})`,
  );
});

describe("receiverOriginsLanguages", () => {
  it.todo(
    `reads each model through the origin its case is there for (${L7_UNITS})`,
  );
  it.todo(`follows the container's own access, on its binding (${L7_UNITS})`);
});

describe("declaredSlotsLanguages", () => {
  it.todo(
    `gives Go's summaries the slots TypeScript's get, declared and recorded (${L7_UNITS}, and ${L8_RESPONSES})`,
  );
  it.todo(
    `finds the same values under the declared paths, and a statement's values in the call it is handed to (${L7_UNITS})`,
  );
});

describe("valuePolicyLanguages", () => {
  it.todo(
    `reads each case of a payload the way the value policy says (${L7_UNITS})`,
  );
});

describe("testFoldersLanguages", () => {
  it.todo(
    `never fills a production parameter from a stub a _test.go file passes, at the run's root or in a module under it (${L11_TESTS})`,
  );
});

describe("unreachableLanguages", () => {
  it.todo(
    `says a 404 can no longer happen once the helper always returns a value, and leaves one in reach alone (${L7_UNITS}, ${L8_RESPONSES}, and L12's net/http pack)`,
  );
});
