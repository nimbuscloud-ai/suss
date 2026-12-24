from sqlalchemy import create_engine, text

engine = create_engine("sqlite:///:memory:")


class TableClient:
    def __init__(self, prefix: str) -> None:
        self.prefix = prefix

    def load_row(self, name: str) -> None:
        with engine.connect() as conn:
            conn.execute(
                text(f"SELECT id FROM {self.prefix}{name} WHERE id = :id"),
                {"id": "1"},
            )


client = TableClient("app_")


def orders() -> None:
    client.load_row("orders")


def users() -> None:
    client.load_row("users")
