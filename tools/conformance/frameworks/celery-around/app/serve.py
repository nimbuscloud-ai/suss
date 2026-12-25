# Sends one task for each request to a worker in this process. Reports the
# error, whether the task's function ran, and the other tasks it sent.
import json
import os
import threading
import time
from functools import wraps
from http.server import BaseHTTPRequestHandler, HTTPServer

from celery.signals import before_task_publish, task_failure, task_postrun, worker_ready

from rates import tasks

DONE = threading.Event()
READY = threading.Event()
CURRENT = {"id": None, "ran": False, "error": None}
SENT: list[dict] = []


@worker_ready.connect
def on_ready(**_kwargs):
    READY.set()


@before_task_publish.connect
def on_publish(sender=None, body=None, headers=None, **_kwargs):
    if CURRENT["id"] is None:
        CURRENT["id"] = headers["id"]
        return
    args, kwargs, _embed = body
    SENT.append({"channel": sender, "payload": [f"${i}" for i in range(len(args))] + sorted(kwargs)})


@task_failure.connect
def on_failure(task_id=None, exception=None, **_kwargs):
    if task_id == CURRENT["id"]:
        CURRENT["error"] = type(exception).__name__


@task_postrun.connect
def on_end(task_id=None, **_kwargs):
    if task_id == CURRENT["id"]:
        DONE.set()


def noted(task):
    function = task.run

    @wraps(function)
    def run_task(*args, **kwargs):
        if task.request.id == CURRENT["id"]:
            CURRENT["ran"] = True
        return function(*args, **kwargs)

    return run_task


for each in (tasks.fetch_rates, tasks.show_rates, tasks.compare_rates):
    each.run = noted(each)


def run(producer: str, args: list) -> dict:
    CURRENT.update(id=None, ran=False, error=None)
    SENT.clear()
    DONE.clear()
    getattr(tasks, producer).delay(*args)
    if not DONE.wait(timeout=20):
        raise TimeoutError(f"{producer} wasn't done in time")

    return {
        "sql": [],
        "sends": [{"messageBus": "celery", "producer": producer, **sent} for sent in SENT],
        "error": CURRENT["error"],
        "skipped": CURRENT["error"] is None and not CURRENT["ran"],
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
