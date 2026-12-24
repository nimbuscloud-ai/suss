from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


class TableClient:
    def load_row(self, table: str) -> None:
        with engine.connect() as conn:
            conn.execute(
                text(f"SELECT id FROM {table} WHERE id = :id"), {"id": "1"}
            )


client = TableClient()


def orders() -> None:
    client.load_row("orders")


def users() -> None:
    client.load_row("users")
