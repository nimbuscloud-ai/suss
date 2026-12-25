from concurrent.futures import ThreadPoolExecutor

from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")

pool = ThreadPoolExecutor(max_workers=2)


def load_row(table: str) -> None:
    with engine.connect() as conn:
        conn.execute(text(f"SELECT id FROM {table} WHERE id = :id"), {"id": "1"})


def orders() -> None:
    load_row("orders")


def users() -> None:
    pool.submit(load_row, "users").result()
