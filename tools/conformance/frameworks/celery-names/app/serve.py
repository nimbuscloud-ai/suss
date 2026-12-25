import inspect
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

from celery.signals import before_task_publish, task_prerun

from shop import api, tasks
from shop.worker import celery_app

LOCK = threading.Lock()
CURRENT_PRODUCER = ""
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
    if queue and queue not in ("default", "celery"):
        return f"{queue}#{task_name}"
    return task_name


def routed_queue(task_name: str) -> str | None:
    route = celery_app.amqp.router.route({}, task_name)
    queue = route.get("queue")
    if hasattr(queue, "name"):
        return queue.name
    return queue if isinstance(queue, str) else None


@before_task_publish.connect
def on_publish(sender=None, body=None, routing_key=None, **kwargs):
    task_args, task_kwargs = (body[0], body[1]) if isinstance(body, tuple) and len(body) >= 2 else ((), {})
    queue = routing_key or routed_queue(sender)
    with LOCK:
        CURRENT_SENDS.append(
            {
                "messageBus": "celery",
                "producer": CURRENT_PRODUCER,
                "channel": channel_for(sender, queue),
                "payload": payload_slots(task_args, task_kwargs),
            }
        )


@task_prerun.connect
def on_prerun(task=None, args=None, kwargs=None, **extra):
    queue = getattr(task.request, "delivery_info", {}).get("routing_key") or routed_queue(task.name)
    handler = to_camel(task.run.__name__)
    with LOCK:
        DELIVERED.append(
            {
                "messageBus": "celery",
                "channel": channel_for(task.name, queue),
                "handler": handler,
                "receives": payload_slots(args, kwargs),
            }
        )


def registered_workers() -> list[dict]:
    workers = []
    for name, task in sorted(celery_app.tasks.items()):
        if name.startswith("celery."):
            continue
        queue = routed_queue(name)
        sig = inspect.signature(task.run)
        params = [p for p in sig.parameters.values() if p.name != "self"]
        handler = to_camel(task.run.__name__)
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
    "sendShip": api.send_ship,
    "sendCharge": api.send_charge,
    "sendPack": api.send_pack,
    "sendInvoice": api.send_invoice,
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
        fn = PRODUCERS[producer_name]

        global CURRENT_PRODUCER
        with LOCK:
            CURRENT_PRODUCER = producer_name
            CURRENT_SENDS.clear()
            DELIVERED.clear()

        fn(*body.get("args", []))
        deadline = time.monotonic() + 2.0
        while time.monotonic() < deadline:
            with LOCK:
                if len(DELIVERED) >= 1 and len(CURRENT_SENDS) >= 1:
                    break
            time.sleep(0.02)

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
                "--queues=celery,default,shipping",
                "--without-gossip",
                "--without-mingle",
                "--without-heartbeat",
                "--loglevel=ERROR",
            ]
        },
        daemon=True,
    )
    worker_thread.start()
    HTTPServer(("127.0.0.1", int(os.environ["PORT"])), Handler).serve_forever()


if __name__ == "__main__":
    main()
