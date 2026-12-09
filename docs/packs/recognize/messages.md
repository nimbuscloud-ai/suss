---
title: Messages
description: Declare queue producers and consumers with messageSends, messageReceives and configuredSends.
---

# Messages

Use `messageSends` for calls that put a message on a queue, topic or event bus. Use `messageReceives` for handlers that decode a message handed in by the platform. Together they record both sides of a message-bus boundary so `suss check` can compare the payload fields a producer sends against the fields a consumer reads.

## `messageSends`

A `messageSends` declaration states:

- `wire`: the message bus name in the IR, such as `"aws_sqs"`, `"aws_sns"`, `"aws_eventbridge"` or `"bullmq"`.
- `client`: where the producer client comes from, such as `constructedFrom("@aws-sdk/client-sqs")`.
- `messages`: where the message object or batch lives.
  - `{ each: "theInput" }` for a call that sends one message object.
  - `{ each: "in", property: "Entries" }` for a batch call whose messages are items of a list under `Entries`.
  - `{ each: "theCall" }` when the message comes straight from the call's positional arguments.
- `channel`: the parts that make up the channel name, joined by `channelSeparator` (which defaults to `"#"`). Add `on: "theInput"` when a batch command states the queue once on the outer input beside the list of entries.
- `body`: the property name containing the payload (such as `"MessageBody"`), `{ wholeMessage: true }`, or an argument pick.
- `routingKey`: an optional property or argument pick recorded as a routing key outside the channel name.
- `unsettledName`: defaults to `"reference"`, because queue URLs frequently arrive from environment variables rather than string literals.

Use `.methods(...)` for method calls like `sqs.send(...)` and `.calls(...)` for imported functions like `publishEvent(subject, body)`.

## `messageReceives`

A consumer often doesn't import the producer SDK. It receives an event from the platform and decodes its body with the language's JSON decoder. `messageReceives` matches at the decode call instead of a client receiver:

- `wire`: the bus name matching the producer's `wire`.
- `codec`: the encoding, such as `"json"`, which selects `JSON.parse` in TypeScript, `json.loads` in Python or `JSON.parse` in Ruby.
- `envelope`: the paths from the handler's event parameter to the encoded string, tried in order.
  - `{ read: "Records" }` reads a property or dictionary key.
  - `{ each: true }` steps into an element of a loop or `.map` callback.
  - `from: typed(...)` requires the value the path starts on to have a matching type annotation. Ruby doesn't declare types. Envelopes with `from` are skipped in Ruby.

A receive effect doesn't record a channel by itself because the deployment template binds the handler to a queue. The fields recorded are the properties the handler reads off the decoded payload.

## TypeScript: SQS producer and consumer

The SQS pack declares two `messageSends` chains (single and batch) and one `messageReceives` chain:

```ts
import {
  constructedFrom,
  messageReceives,
  messageSends,
  typed,
} from "@suss/recognize";

const SQS = "@aws-sdk/client-sqs";

const INSIDE_THE_COMMAND = (named: string[]) => ({
  send: {
    input: {
      at: 0,
      of: [
        {
          to: "argument" as const,
          at: 0,
          origin: constructedFrom({ from: [SQS], named }),
        },
      ],
    },
  },
});

const SEND_ONE = messageSends({
  wire: "aws_sqs",
  client: constructedFrom(SQS),
  messages: { each: "theInput" },
  channel: [{ property: ["QueueUrl"] }],
  body: "MessageBody",
})
  .methods(INSIDE_THE_COMMAND(["SendMessageCommand"]))
  .example(
    'client.send(new SendMessageCommand({ QueueUrl: "ticket-events", MessageBody: "{}" }))',
  );

const SEND_BATCH = messageSends({
  wire: "aws_sqs",
  client: constructedFrom(SQS),
  messages: { each: "in", property: "Entries" },
  channel: [{ property: ["QueueUrl"], on: "theInput" }],
  body: "MessageBody",
})
  .methods(INSIDE_THE_COMMAND(["SendMessageBatchCommand"]))
  .example(
    'client.send(new SendMessageBatchCommand({ QueueUrl: "ticket-events", Entries: [{ MessageBody: "{}" }] }))',
  );

const RECEIVE = messageReceives({
  wire: "aws_sqs",
  codec: "json",
  envelope: [
    { path: [{ read: "Records" }, { each: true }, { read: "body" }] },
    {
      from: typed({ from: ["aws-lambda"], named: ["SQSRecord"] }),
      path: [{ read: "body" }],
    },
  ],
}).example(
  "for (const record of event.Records) { const { id } = JSON.parse(record.body); }",
);
```

<!-- suss:example -->

Producer in `src/dispatch.ts`:

<!-- suss:file src/dispatch.ts -->

```ts
import { Hono } from "hono";
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";

const app = new Hono();
const sqs = new SQSClient({});

app.post("/tickets", async (c) => {
  const { ticketId, title } = await c.req.json();
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: "ticket-events",
      MessageBody: JSON.stringify({ ticketId, title }),
    }),
  );
  return c.json({ queued: true }, 202);
});
```

Consumer in `src/worker.ts`:

<!-- suss:file src/worker.ts -->

```ts
import type { SQSEvent } from "aws-lambda";

export async function handler(event: SQSEvent) {
  for (const record of event.Records) {
    const payload = JSON.parse(record.body);
    console.log(payload.ticketId, payload.title);
  }
}
```

Run extraction with `hono`, `aws-sqs` and `aws-lambda`:

```bash
suss extract --dir src -f hono -f aws-sqs -f aws-lambda -o summaries.json
suss inspect summaries.json
```

```
dispatch.ts
└─ POST /tickets  (hono handler | line 7)
       -> 202 { queued }
         + c.req.json
         + JSON.stringify
         + sqs.send
         + writes bus:aws_sqs ticket-events

worker.ts
└─ handler  (reachable library | line 3)
       -> return
         + JSON.parse
         + console.log
         + reads bus:aws_sqs (channel named at runtime)

2 summaries.
```

The route records `+ writes bus:aws_sqs ticket-events`, and the worker records `+ reads bus:aws_sqs (channel named at runtime)`. When a CloudFormation or Terraform contract binds the worker to `ticket-events`, `suss check` pairs both sides and checks `ticketId` and `title`.

## Custom producer wrappers with `configuredSends`

Teams often wrap a queue SDK behind an internal helper package so application files never import `@aws-sdk/client-sqs`. A pack can accept producer specs from a [dependency stub](/guides/teach-a-dependency#the-spec-field) and turn each entry into `messageSends` chains with `configuredSends(entry, wire)`:

```ts
import { configuredSends } from "@suss/recognize";

const producers = (options.producers ?? []).flatMap((producer) =>
  configuredSends(producer, "aws_sqs"),
);
```

Each entry either describes a method on a typed receiver (`module`, `receiver`, `method`, `subjectArg`, `bodyArg`) or an exported function or class method (`module`, `export`, `subject: { at }`, `payload: { at }`).
