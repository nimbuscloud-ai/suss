from fastapi import FastAPI

from shop.tasks import pack_order, record_order, route_order

app = FastAPI()


@app.post("/orders/pack")
def enqueue_pack(order_id: str) -> dict:
    pack_order.delay(order_id)
    return {"queued": True}


@app.post("/orders/route")
def enqueue_route(order_id: str, urgent: str = "") -> dict:
    queue = "fast" if urgent else "slow"
    route_order.apply_async(args=(order_id,), queue=queue)
    return {"queued": True}


@app.post("/orders/built")
def enqueue_built(order_id: str, vip: str = "") -> dict:
    payload: dict[str, str] = {"order_id": order_id}
    if vip:
        payload["priority"] = "high"
    record_order.apply_async(kwargs=payload)
    return {"queued": True}
