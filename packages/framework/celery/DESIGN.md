# Design of `@suss/framework-celery`

The [README](./README.md) lists what this pack reads for Python projects using Celery.

## Channel naming and queue pairing

`celeryJobQueue()` configures a `PyJobQueue` entry on `@suss/adapter-python` with `messageBus: "celery"`:

- **Task consumers**: `@app.task` and `@shared_task` (on any `Celery(...)` instance or `celery.current_app`, including straight-through project decorator wrappers) produce `consumer` units. The task name comes from `name=` (evaluated across module constants) or defaults to `<dotted.module.path>.<function_name>`. When the decorator sets `queue="fulfillment"`, the consumer's channel is written `fulfillment#<task_name>`; without `queue=`, it is `<task_name>`.
- **Task enqueues**: `task.delay(...)`, `task.apply_async(...)`, and `app.send_task("...")` emit `message-send` effects whose channel is always the unprefixed `<task_name>` (any per-call `apply_async(queue="...")` argument is omitted from the channel). `@suss/checker`'s message-bus pass pairs an unprefixed `<task_name>` send with a `<queue>#<task_name>` consumer regardless of which queue the task runs on, and records a `sent` dispatch edge so `suss ask` reach queries follow routes into the tasks they enqueue.
- **Orphan suppression**: tasks triggered only by `beat_schedule` or external services aren't enqueued by code in the run, and `@suss/checker` exempts Celery consumers from orphan-consumer findings.

## Payload encoding and composition

`delay` uses `spread` argument extraction while `apply_async` and `send_task` use `packed` (`args` at positional 0 / `args=`, `kwargs` at positional 1 / `kwargs=`; shifted by one after `name` on `send_task`). Positional arguments become an array, keyword arguments become an object, and calls supplying both become a two-element `[args, kwargs]` array matching Celery's wire envelope. Calls unpacking `*args` or `**kwargs` leave the message body unset.

`withCelery(pack)` appends `celeryJobQueue()` onto an existing `PythonPack`'s `jobQueues` list when composing packs programmatically.
