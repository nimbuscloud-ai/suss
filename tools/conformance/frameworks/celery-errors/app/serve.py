# Sends one task for each request to a worker in this process, and waits
# until Celery is done with it. Reports how often it ran, the last error,
# whether that counts as a failure, and the other tasks that were sent.
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

from celery import states
from celery.signals import before_task_publish, task_failure, task_postrun, task_prerun, worker_ready

from rates import tasks

DONE = threading.Event()
READY = threading.Event()
CURRENT = {"task": "", "runs": 0, "error": None, "state": None}
SENT: list[dict] = []


@worker_ready.connect
def on_ready(**_kwargs):
    READY.set()


@before_task_publish.connect
def on_publish(sender=None, body=None, **_kwargs):
    if sender != CURRENT["task"]:
        args, kwargs, _embed = body
        SENT.append({"channel": sender, "payload": [f"${i}" for i in range(len(args))] + sorted(kwargs)})


@task_prerun.connect
def on_start(sender=None, **_kwargs):
    if sender.name == CURRENT["task"]:
        CURRENT["runs"] += 1


@task_failure.connect
def on_failure(sender=None, exception=None, **_kwargs):
    CURRENT["error"] = type(exception).__name__


@task_postrun.connect
def on_end(sender=None, state=None, **_kwargs):
    if sender.name == CURRENT["task"] and state != states.RETRY:
        CURRENT["state"] = state
        DONE.set()


def run(producer: str, args: list) -> dict:
    task = getattr(tasks, producer)
    CURRENT.update(task=task.name, runs=0, error=None, state=None)
    SENT.clear()
    DONE.clear()
    task.delay(*args)
    if not DONE.wait(timeout=20):
        raise TimeoutError(f"{producer} wasn't done in time")

    sends = [{"messageBus": "celery", "producer": producer, **sent} for sent in SENT]
    if CURRENT["state"] == states.SUCCESS:
        return {"sql": [], "sends": sends, "error": None}

    # Celery sends no signal with the error for a task it ignores.
    dropped = CURRENT["state"] == states.IGNORED
    return {
        "sql": [],
        "sends": sends,
        "error": "Ignore" if dropped else CURRENT["error"],
        "failure": {"runs": CURRENT["runs"], "outcome": "dropped" if dropped else "fails"},
    }


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        return

    def send_json(self, payload: dict) -> None:
        raw = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        self.send_json({"tables": {}})

    def do_POST(self):
        length = int(self.headers.get("content-length", "0"))
        body = json.loads(self.rfile.read(length))
        self.send_json(run(body["producer"], body.get("args", [])))


WORKER = ["worker", "--pool=solo", "--without-gossip", "--without-mingle", "--without-heartbeat", "--loglevel=CRITICAL"]
threading.Thread(target=tasks.celery_app.worker_main, args=(WORKER,), daemon=True).start()
READY.wait(timeout=20)
time.sleep(0.2)
HTTPServer(("127.0.0.1", int(os.environ["PORT"])), Handler).serve_forever()
