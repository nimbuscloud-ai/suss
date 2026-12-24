# Runs one task for each request, and reports the SQL that SQLAlchemy sent,
# the jobs that were queued and the error the caller got.
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer

from celery.signals import before_task_publish
from sqlalchemy.event import listen
from sqlalchemy.orm import Session

from store import notices, tasks
from store.database import engine
from store.models import Base, Invoice, Member, Order

SQL: list[str] = []
SENT: list[dict] = []

Base.metadata.create_all(engine)
with Session(engine) as seed:
    seed.add_all([Order(title="First Order"), Member(name="Ada"), Invoice(status="new")])
    seed.commit()

listen(engine, "begin", lambda _connection: SQL.append("BEGIN"))
listen(engine, "commit", lambda _connection: SQL.append("COMMIT"))
listen(engine, "rollback", lambda _connection: SQL.append("ROLLBACK"))


def on_statement(_connection, _cursor, statement, *_rest):
    SQL.append(statement)


listen(engine, "before_cursor_execute", on_statement)


@before_task_publish.connect
def on_publish(sender=None, body=None, **_kwargs):
    args, kwargs, _embed = body
    SENT.append({"channel": sender, "payload": [f"${i}" for i in range(len(args))] + sorted(kwargs)})


def error_from(producer: str, args: list) -> str | None:
    module = notices if hasattr(notices, producer) else tasks
    try:
        getattr(module, producer)(*args)
    except Exception as error:
        return type(error).__name__
    return None


def run(producer: str, args: list) -> dict:
    SQL.clear()
    SENT.clear()
    error = error_from(producer, args)
    sends = [{"messageBus": "celery", "producer": producer, **sent} for sent in SENT]
    return {"sql": list(SQL), "sends": sends, "error": error}


def tables() -> dict:
    return {
        name: {"name": name, "columns": list(table.columns.keys())}
        for name, table in Base.metadata.tables.items()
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
        self.send_json({"tables": tables()})

    def do_POST(self):
        length = int(self.headers.get("content-length", "0"))
        body = json.loads(self.rfile.read(length))
        self.send_json(run(body["producer"], body.get("args", [])))


HTTPServer(("127.0.0.1", int(os.environ["PORT"])), Handler).serve_forever()
