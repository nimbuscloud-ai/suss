# @suss/framework-celery

Framework pack for [Celery](https://docs.celeryq.dev/) tasks and task enqueues in Python.

```sh
suss extract -f fastapi -f celery
```

`@app.task` and `@shared_task` create task summaries directly. Pass `-f fastapi` or `-f flask-restx` in the same run to read HTTP routes that enqueue tasks.

```python
from celery import Celery
from fastapi import FastAPI

app = FastAPI()
celery_app = Celery("shop")

@celery_app.task(name="orders.ship", queue="fulfillment")
def ship_order(order_id: int) -> None:
    mark_shipped(order_id)

@app.post("/orders/{order_id}/ship")
def confirm_checkout(order_id: int) -> dict:
    ship_order.delay(order_id)
    return {"queued": True}
```

## What suss reads

| You write | suss records |
|---|---|
| `@app.task` or `@shared_task` | a background task summary named from `name="..."` or the function's dotted module path (recording `queue="..."` when set) |
| `ship_order.delay(order_id, notify=True)` | an enqueue linked to `ship_order` in `suss check` and `suss ask`, with positional and keyword arguments recorded as the payload |
| `ship_order.apply_async((order_id,), {"notify": True})` or `args=` / `kwargs=` | the same enqueue and payload linked to `ship_order` |
| `celery_app.send_task("orders.ship", args=[order_id], kwargs={...})` | an enqueue linked to the task named `"orders.ship"` |
| project decorator wrappers around `@app.task` or `@shared_task` | discovers the decorated function as a task when the wrapper passes arguments straight through |

## Options

This pack doesn't take any options.

## What it can't read

- When the task behind `.delay(...)` or `.apply_async(...)` is a function parameter, a dynamic attribute, or imported inside an `if` or `try` block, suss can't tell which task it enqueues and leaves it unpaired. Calls that unpack `*args` or `**kwargs` don't record payload arguments.
- A per-call queue override such as `apply_async(queue="priority")` isn't read; suss still pairs the call with the task by name.
- Canvas primitives (`task.s(...)`, `signature`, `chain`, `group`, `chord`), class-based tasks registered with `app.register_task`, and routing or schedules in Celery config (`task_routes`, `beat_schedule`) aren't read.
- Default task names follow the file's dotted Python import path. Tasks run from `__main__` or apps that override `gen_task_name` get a different name at runtime.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-celery.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
