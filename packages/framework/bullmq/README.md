# @suss/framework-bullmq

Framework pack for [BullMQ](https://docs.bullmq.io/) job queues and workers in TypeScript and JavaScript.

```sh
suss extract -f bullmq
```

```ts
import { Queue, Worker } from "bullmq";

const emails = new Queue("emails");

export async function queueWelcome(userId: string) {
  await emails.add("welcome", { userId });
}

new Worker("emails", async (job) => {
  await sendWelcome(job.data.userId);
});
```

## What suss reads

| You write | suss records |
|---|---|
| `new Worker("emails", processor, opts)` | a consumer unit on `bullmq` channel `"emails"` (inline or imported `processor`), recording its reads, writes, returns, and throws |
| `queue.add("welcome", data, opts)` | a message send on the queue name passed to `new Queue("emails")`, with `data` as the body and `"welcome"` as the routing key |
| `queue.addBulk([{ name, data }])` | one message send per item in the list on that queue's channel |
| `queue.upsertJobScheduler(id, repeat, { name, data })` | a message send on that queue's channel from the job template |
| `flowProducer.add({ name, queueName, data })`, `.addBulk([...])` | a message send on each top-level job's `queueName` from `new FlowProducer()` |
| queues imported across files, kept on a class field, or returned by a helper | sends traced back to the `new Queue(queueName)` call that built the queue |

## Options

This pack doesn't take any options.

## What it can't read

- `new Worker(...)` creates consumer units directly, while `queue.add(...)` attaches to the route or function that calls it. Pass `-f express`, `-f fastify`, `-f hono`, or `-f package-exports` alongside `-f bullmq` when extracting files that only enqueue jobs.
- When a `Queue` arrives as a function parameter (`function enqueue(q: Queue)`), comes from a `globalThis` cache with multiple assignments, or belongs to the older `bull` package, suss can't trace it to `new Queue(...)` and skips the send.
- Sandboxed processor file paths (`new Worker("emails", "./processor.js")`) and nested `children` inside a `FlowProducer` job aren't read.
- suss pairs producers and workers by queue name and doesn't yet compare fields read off `job.data` against the payload passed to `queue.add(...)`.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-bullmq.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
