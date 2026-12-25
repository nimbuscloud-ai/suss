import inspect
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

from celery.signals import before_task_publish, task_prerun

from museum import api, tasks
from museum.worker import celery_app

LOCK = threading.Lock()
CURRENT_PRODUCER = ""
CURRENT_SENDS: list[dict] = []
DELIVERED: list[dict] = []
RESULTS: list[dict] = []
CHANNEL_OF_JOB: dict[str, str] = {}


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
    task_args, task_kwargs = (body[0], body[1]) if isinstance(body, tuple) and len(body) >= 2 else ((), {})
    queue = routing_key
    if not queue:
        registered = celery_app.tasks.get(sender)
        queue = getattr(registered, "queue", None) or "default"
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
    queue = getattr(task.request, "delivery_info", {}).get("routing_key") or getattr(task, "queue", None)
    handler = to_camel(task.run.__name__ if task.run.__name__ != "run" else type(task).__name__)
    channel = channel_for(task.name, queue)
    with LOCK:
        DELIVERED.append(
            {
                "messageBus": "celery",
                "channel": channel,
                "handler": handler,
                "receives": payload_slots(args, kwargs),
            }
        )
        CHANNEL_OF_JOB[task.request.id] = channel
        # A chain passes what the job before returned as the first argument.
        if task.request.parent_id in CHANNEL_OF_JOB:
            RESULTS.append(
                {
                    "messageBus": "celery",
                    "channel": channel,
                    "from": CHANNEL_OF_JOB[task.request.parent_id],
                    "fields": sorted(args[0]),
                }
            )


def registered_workers() -> list[dict]:
    workers = []
    for name, task in sorted(celery_app.tasks.items()):
        if name.startswith("celery."):
            continue
        queue = getattr(task, "queue", None)
        sig = inspect.signature(task.run)
        params = [p for p in sig.parameters.values() if p.name != "self"]
        handler = to_camel(task.run.__name__ if task.run.__name__ != "run" else type(task).__name__)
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
    "enqueuePass": api.enqueue_pass,
    "enqueuePriority": api.enqueue_priority,
    "enqueueNotice": api.enqueue_notice,
    "enqueueAudit": api.enqueue_audit,
    "enqueueSignature": api.enqueue_signature,
    "enqueueLabel": api.enqueue_label,
    "enqueueCount": api.enqueue_count,
    "enqueueArchive": api.enqueue_archive,
}

# The worker sends the second job of a chain when the first one is done,
# and it looks for jobs once a second.
CHAINED_JOBS = {"enqueueLabel": 2}
CHAIN_TIMEOUT = 10.0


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
            RESULTS.clear()

        fn(*body.get("args", []))
        chained = CHAINED_JOBS.get(producer_name, 1)
        deadline = time.monotonic() + (0.4 if chained == 1 else CHAIN_TIMEOUT)
        while time.monotonic() < deadline:
            with LOCK:
                if len(DELIVERED) >= chained and len(CURRENT_SENDS) >= chained:
                    break
            time.sleep(0.02)
        else:
            if chained > 1:
                raise TimeoutError(f"{producer_name} didn't send {chained} jobs in time")

        with LOCK:
            sends = list(CURRENT_SENDS)
            delivered = list(DELIVERED)
            results = list(RESULTS)

        self._send_json({"broker": "memory://", "sends": sends, "delivered": delivered, "results": results})


def main() -> None:
    _ = tasks
    worker_thread = threading.Thread(
        target=celery_app.worker_main,
        kwargs={
            "argv": [
                "worker",
                "--pool=solo",
                "--queues=default,passes",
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
