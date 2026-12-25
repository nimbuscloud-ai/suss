from fastapi import FastAPI

from .table import registry


def _register_orders(app: FastAPI) -> None:
    @app.get("/table/orders")
    async def table_orders():
        return {"table": "orders"}


def _register_users(app: FastAPI) -> None:
    @app.get("/table/users")
    async def table_users():
        return {"table": "users"}


registry["orders"] = _register_orders
registry["users"] = _register_users
