from shop.worker import celery_app


@celery_app.task(name="shop.notify_order")
def notify_order(order_id: str) -> dict:
    return {"notified": order_id}


@celery_app.task(name="shop.pack_order")
def pack_order(order_id: str) -> dict:
    notify_order.delay(order_id)
    return {"packed": order_id}


@celery_app.task(name="shop.route_order")
def route_order(order_id: str) -> dict:
    return {"routed": order_id}


@celery_app.task(name="shop.record_order")
def record_order(order_id: str, priority: str | None = None) -> dict:
    return {"order_id": order_id, "priority": priority}
