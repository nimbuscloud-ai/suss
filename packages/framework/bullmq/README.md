# @suss/framework-bullmq

Framework pack for [BullMQ](https://docs.bullmq.io/) job queues and workers in TypeScript and JavaScript.

```sh
suss extract -f node -f bullmq
```

`new Worker(...)` creates worker summaries directly. Pass `-f node` alongside `-f bullmq` to read standalone files that export job-enqueuing functions, or pass a route pack such as `-f express`, `-f fastify`, or `-f hono` when routes enqueue jobs.

```ts
import { Queue, Worker } from "bullmq";

const connection = { host: "localhost", port: 6379 };
const emails = new Queue("emails", { connection });

export async function queueWelcome(userId: string) {
  await emails.add("welcome", { userId });
}

new Worker(
  "emails",
  async (job) => {
    await sendWelcome(job.data.userId);
  },
  { connection },
);
```

## What suss reads

| You write | suss records |
|---|---|
| `new Worker("emails", processor, opts)` | a worker consumer on queue `emails` (inline or imported `processor`), recording what it reads, writes, calls, and throws |
| `emails.add("welcome", data, opts)` | a send to queue `emails` with `data` as the payload and `"welcome"` as the job name, linking callers to the `emails` worker in `suss check` and `suss ask` |
| `emails.addBulk([{ name, data }])` | one send per item in the array to that queue |
| `emails.upsertJobScheduler(id, repeat, { name, data })` | a send to that queue from the scheduled job template |
| `flowProducer.add({ name, queueName, data })`, `.addBulk([...])` | a send to `queueName` for each top-level flow job |
| queues imported across files, stored on a class field, or returned by a helper | sends traced back to the `new Queue("emails")` call that created the queue |

## Options

This pack doesn't take any options.

## What it can't read

- When a `Queue` arrives as a function parameter (`function enqueue(q: Queue)`), suss traces it when a caller in the run passes a `Queue` instance and skips it when the function isn't called with one. Queues read from a `globalThis` cache with multiple assignments or from the older `bull` package aren't traced.
- Sandboxed processor file paths (`new Worker("emails", "./processor.js")`) and nested `children` inside a `FlowProducer` job aren't read.
- suss pairs producers and workers by queue name and doesn't yet compare fields read off `job.data` against the payload passed to `queue.add(...)`.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-bullmq.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
