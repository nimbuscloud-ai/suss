# @suss/framework-celery

Framework pack for [Celery](https://docs.celeryq.dev/) tasks and task enqueues in Python.

```sh
suss extract -f celery
```

```python
from celery import Celery

celery_app = Celery("shop")

@celery_app.task(name="orders.ship", queue="fulfillment")
def ship_order(order_id: int) -> None:
    mark_shipped(order_id)

def confirm_checkout(order_id: int) -> None:
    ship_order.delay(order_id)
```

## What suss reads

| You write | suss records |
|---|---|
| `@app.task` or `@shared_task` (on `Celery(...)` or `celery.current_app`) | a consumer unit on `celery`, using `name="..."` (or the function's dotted module path) and prefixing `queue="..."` as `<queue>#<name>` when set |
| `ship_order.delay(order_id, notify=True)` | a message send to that task's name with positional and keyword arguments as the body |
| `ship_order.apply_async((order_id,), {"notify": True})` or `args=` / `kwargs=` | a message send to that task's name with the same body shape |
| `celery_app.send_task("orders.ship", args=[order_id], kwargs={...})` | a message send to the named task string |
| project decorator wrappers around `@app.task` or `@shared_task` | a task consumer unit when the wrapper passes its arguments straight through |

## Options

This pack doesn't take any options.

## What it can't read

- Pass `-f fastapi` or `-f flask-restx` alongside `-f celery` when HTTP routes enqueue tasks. `suss check` and `suss ask` then connect each route to the tasks it triggers.
- When the task behind `.delay(...)` or `.apply_async(...)` is a function parameter, a dynamic attribute, or imported inside an `if` or `try` block, suss records the send with an unset channel and an `unfollowedCall` gap. Calls that unpack `*args` or `**kwargs` omit the message body.
- Canvas primitives (`task.s(...)`, `signature`, `chain`, `group`, `chord`), class-based tasks registered with `app.register_task`, and routing or schedules in Celery config (`task_routes`, `beat_schedule`) aren't read.
- Default task names follow the file's dotted Python import path. Tasks run from `__main__` or apps that override `gen_task_name` get a different name at runtime.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-celery.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
