import os
import uuid

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import create_engine, text

engine = create_engine(os.environ["DATABASE_URL"])
app = FastAPI()


class NewOrder(BaseModel):
    quantity: int


def insert_order(order_id: str, quantity: int) -> None:
    with engine.begin() as conn:
        conn.execute(
            text("INSERT INTO orders (id, quantity) VALUES (:id, :quantity)"),
            {"id": order_id, "quantity": quantity},
        )


@app.post("/orders", status_code=201)
def create_order(order: NewOrder):
    if order.quantity < 1:
        return JSONResponse(
            status_code=400, content={"error": "quantity must be at least 1"}
        )
    order_id = str(uuid.uuid4())
    insert_order(order_id, order.quantity)
    return {"id": order_id, "quantity": order.quantity}


@app.post("/orders/express", status_code=201)
def create_express_order(order: NewOrder):
    order_id = str(uuid.uuid4())
    insert_order(order_id, order.quantity)
    return {"id": order_id, "quantity": order.quantity}


@app.get("/orders/{order_id}")
def get_order(order_id: str):
    with engine.connect() as conn:
        row = conn.execute(
            text("SELECT id, quantity FROM orders WHERE id = :id"), {"id": order_id}
        ).first()
    if row is None:
        return JSONResponse(status_code=404, content={"error": "not found"})
    return {"id": row.id, "quantity": row.quantity}
