import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer

from sqlalchemy.event import listen
from sqlalchemy.orm import Session

from store import tasks
from store.database import engine
from store.models import Base, Basket, Order, OrderLine, Ticket

SQL: list[str] = []

Base.metadata.create_all(engine)
with Session(engine) as seed:
    basket = Basket(owner="Ada")
    basket.items.append(OrderLine(sku="SKU-1"))
    seed.add_all([Order(title="First"), Ticket(code="T-1"), basket])
    seed.commit()

listen(engine, "begin", lambda _connection: SQL.append("BEGIN"))
listen(engine, "commit", lambda _connection: SQL.append("COMMIT"))
listen(engine, "rollback", lambda _connection: SQL.append("ROLLBACK"))


def on_statement(_connection, _cursor, statement, *_rest):
    SQL.append(statement)


listen(engine, "before_cursor_execute", on_statement)


def error_from(producer: str, args: list) -> str | None:
    try:
        getattr(tasks, producer)(*args)
    except Exception as error:
        return type(error).__name__
    return None


def run(producer: str, args: list) -> dict:
    SQL.clear()
    error = error_from(producer, args)
    return {"sql": list(SQL), "sends": [], "error": error}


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
