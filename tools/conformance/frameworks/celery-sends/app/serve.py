import inspect
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

from celery.signals import before_task_publish, task_postrun, task_prerun

from shop import api, tasks
from shop.worker import celery_app

LOCK = threading.Lock()
THREAD_PRODUCER = threading.local()
HTTP_PRODUCER = ""
CURRENT_SENDS: list[dict] = []
DELIVERED: list[dict] = []


def to_camel(name: str) -> str:
    parts = name.split("_")
    return parts[0] + "".join(part.capitalize() for part in parts[1:])


def payload_slots(args, kwargs) -> list[str]:
    slots = [f"${i}" for i in range(len(args or ()))]
    slots.extend(sorted((kwargs or {}).keys()))
    return sorted(set(slots))


def channel_for(task_name: str, queue: str | None) -> str:
    if queue and queue != "default":
        return f"{queue}#{task_name}"
    return task_name


@before_task_publish.connect
def on_publish(sender=None, body=None, routing_key=None, **kwargs):
    task_args, task_kwargs = (
        (body[0], body[1]) if isinstance(body, tuple) and len(body) >= 2 else ((), {})
    )
    queue = routing_key
    if not queue:
        registered = celery_app.tasks.get(sender)
        queue = getattr(registered, "queue", None) or "default"
    producer = getattr(THREAD_PRODUCER, "name", None) or HTTP_PRODUCER
    with LOCK:
        CURRENT_SENDS.append(
            {
                "messageBus": "celery",
                "producer": producer,
                "channel": channel_for(sender, queue),
                "payload": payload_slots(task_args, task_kwargs),
            }
        )


@task_prerun.connect
def on_prerun(task=None, args=None, kwargs=None, **extra):
    queue = getattr(task.request, "delivery_info", {}).get("routing_key") or getattr(
        task, "queue", None
    )
    handler = to_camel(
        task.run.__name__ if task.run.__name__ != "run" else type(task).__name__
    )
    THREAD_PRODUCER.name = handler
    channel = channel_for(task.name, queue)
    sig = inspect.signature(task.run)
    params = [p for p in sig.parameters.values() if p.name != "self"]
    with LOCK:
        DELIVERED.append(
            {
                "messageBus": "celery",
                "channel": channel,
                "handler": handler,
                "receives": [f"${i}" for i in range(len(params))],
            }
        )


@task_postrun.connect
def on_postrun(**extra):
    THREAD_PRODUCER.name = None


def registered_workers() -> list[dict]:
    workers = []
    for name, task in sorted(celery_app.tasks.items()):
        if name.startswith("celery."):
            continue
        queue = getattr(task, "queue", None)
        sig = inspect.signature(task.run)
        params = [p for p in sig.parameters.values() if p.name != "self"]
        handler = to_camel(
            task.run.__name__ if task.run.__name__ != "run" else type(task).__name__
        )
        workers.append(
            {
                "messageBus": "celery",
                "channel": channel_for(name, queue),
                "handler": handler,
                "receives": [f"${i}" for i in range(len(params))],
            }
        )
    return workers


PRODUCERS = {
    "enqueuePack": (api.enqueue_pack, 2, 2),
    "packOrder": (tasks.pack_order.run, 1, 1),
    "enqueueRoute": (api.enqueue_route, 1, 0),
    "enqueueBuilt": (api.enqueue_built, 1, 1),
}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, _format, *_args):
        return

    def _send_json(self, payload: dict, status: int = 200) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/__suss_workers":
            self._send_json({"broker": "memory://", "workers": registered_workers()})
            return
        self._send_json({"error": "not found"}, 404)

    def do_POST(self):
        if self.path != "/__suss_trigger":
            self._send_json({"error": "not found"}, 404)
            return
        length = int(self.headers.get("content-length", "0"))
        body = json.loads(self.rfile.read(length).decode("utf-8"))
        producer_name = body["producer"]
        fn, expected_sends, expected_delivered = PRODUCERS[producer_name]

        global HTTP_PRODUCER
        with LOCK:
            HTTP_PRODUCER = producer_name
            CURRENT_SENDS.clear()
            DELIVERED.clear()

        fn(*body.get("args", []))
        deadline = time.monotonic() + (5.0 if expected_sends > 1 else 1.5)
        while time.monotonic() < deadline:
            with LOCK:
                if (
                    len(DELIVERED) >= expected_delivered
                    and len(CURRENT_SENDS) >= expected_sends
                ):
                    break
            time.sleep(0.02)
        else:
            raise TimeoutError(
                f"{producer_name} expected {expected_sends} sends / {expected_delivered} delivered, got {len(CURRENT_SENDS)} / {len(DELIVERED)}"
            )

        with LOCK:
            sends = list(CURRENT_SENDS)
            delivered = list(DELIVERED)

        self._send_json({"broker": "memory://", "sends": sends, "delivered": delivered})


def main() -> None:
    _ = tasks
    worker_thread = threading.Thread(
        target=celery_app.worker_main,
        kwargs={
            "argv": [
                "worker",
                "--pool=solo",
                "--queues=default",
                "--without-gossip",
                "--without-mingle",
                "--without-heartbeat",
                "--loglevel=ERROR",
            ]
        },
        daemon=True,
    )
    worker_thread.start()
    time.sleep(0.5)

    server = HTTPServer(("127.0.0.1", int(os.environ["PORT"])), Handler)
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
