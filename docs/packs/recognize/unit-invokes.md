---
title: Function invocations
description: Declare calls that invoke deployed serverless functions by name with unitInvokes.
---

# Function invocations

Use `unitInvokes` for SDK calls that invoke a deployed function by name, such as AWS Lambda's `InvokeCommand`. Deployment templates list HTTP triggers and queue triggers, and `unitInvokes` fills in direct function-to-function calls from the code.

## Spec fields

A `unitInvokes` declaration takes:

- `platform`: the deployment target in the IR, such as `"lambda"`.
- `client`: where the client receiver comes from, such as `constructedFrom("@aws-sdk/client-lambda")`.
- `named`: property names on the request object that identify the target function, tried in order (for example `["FunctionName"]`).
- `payload`: optional property name containing the request payload (for example `"Payload"` or `"InvokeArgs"`).
- `unsettledName`: defaults to `"reference"`. Function names often come from environment variables like `process.env.WORKER_FUNCTION`, and keeping the reference lets the checker resolve the function name through deployment config.

Each entry in `.methods(...)` supplies `input`, the `OneArgument` pick pointing at the request object.

## TypeScript: AWS Lambda invoke

AWS SDK v3 splits synchronous and asynchronous invokes into two command classes with different payload properties (`Payload` vs `InvokeArgs`). The Lambda pack writes one declaration per command class:

```ts
import { constructedFrom, unitInvokes } from "@suss/recognize";

const LAMBDA = "@aws-sdk/client-lambda";

const INSIDE_THE_COMMAND = (named: string[]) => ({
  send: {
    input: {
      at: 0,
      of: [
        {
          to: "argument" as const,
          at: 0,
          origin: constructedFrom({ from: [LAMBDA], named }),
        },
      ],
    },
  },
});

const INVOKE = unitInvokes({
  platform: "lambda",
  client: constructedFrom(LAMBDA),
  named: ["FunctionName"],
  payload: "Payload",
})
  .methods(INSIDE_THE_COMMAND(["InvokeCommand"]))
  .example(
    'client.send(new InvokeCommand({ FunctionName: "notify-oncall", Payload: "{}" }))',
  );

const INVOKE_ASYNC = unitInvokes({
  platform: "lambda",
  client: constructedFrom(LAMBDA),
  named: ["FunctionName"],
  payload: "InvokeArgs",
})
  .methods(INSIDE_THE_COMMAND(["InvokeAsyncCommand"]))
  .example(
    'client.send(new InvokeAsyncCommand({ FunctionName: "notify-oncall", InvokeArgs: "{}" }))',
  );
```

Here `of: [{ to: "argument", at: 0, origin: constructedFrom(...) }]` steps from `lambda.send(...)` into its first argument (`new InvokeCommand(...)`), checks that it came from `@aws-sdk/client-lambda`, and reads the command constructor's first argument (`{ at: 0 }`) as the request object.

<!-- suss:example -->

Handler in `src/escalate.ts`:

<!-- suss:file src/escalate.ts -->

```ts
import { Hono } from "hono";
import { LambdaClient, InvokeCommand } from "@aws-sdk/client-lambda";

const app = new Hono();
const lambda = new LambdaClient({});

app.post("/tickets/:id/escalate", async (c) => {
  const ticketId = c.req.param("id");
  await lambda.send(
    new InvokeCommand({
      FunctionName: "notify-oncall",
      Payload: JSON.stringify({ ticketId }),
    }),
  );
  return c.json({ escalated: true }, 202);
});
```

Extract and inspect:

```bash
suss extract --dir src -f hono -f aws-lambda -o summaries.json
suss inspect summaries.json
```

```
escalate.ts
└─ POST /tickets/{id}/escalate  (hono handler | line 7)
       -> 202 { escalated }
         + c.req.param
         + JSON.stringify
         + lambda.send
         + invokes unit:lambda notify-oncall

1 summary.
```

The summary records `+ invokes unit:lambda notify-oncall` on the route transition. If `FunctionName` came from `process.env.NOTIFY_FN`, the invoke would keep `{process.env.NOTIFY_FN}` as its target reference until a deployment contract resolves it.
