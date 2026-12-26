from sqlalchemy import create_engine, text

QUERY_TOKEN = "EXAMPLE_MARKER_IN_QUERY"

engine = create_engine("postgresql://db.example.com/app")


def find_accounts(table: str):
    with engine.connect() as conn:
        conn.execute(text(f"SELECT id FROM {table} WHERE handle = '{QUERY_TOKEN}'"))
        conn.execute(
            text(
                "INSERT INTO accounts (email, password) VALUES ('app@example.com', 'EXAMPLE_MARKER_INSERT')"
            )
        )
        return conn.execute(
            text(f"SELECT id FROM {table} WHERE api_token = 'EXAMPLE_MARKER_QUERY'")
        )
