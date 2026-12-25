from .worker import celery_app


@celery_app.task(name="orders.ship")
def dispatch_order(order_id: str) -> str:
    return f"shipped:{order_id}"


@celery_app.task(name="billing.charge")
def charge_order(order_id: str) -> str:
    return f"charged:{order_id}"


def pack_order(order_id: str) -> str:
    return f"packed:{order_id}"


def build_invoice(order_id: str) -> str:
    return f"invoiced:{order_id}"


TABLE_TASKS = [
    ("warehouse.pack", pack_order),
    ("warehouse.invoice", build_invoice),
]

for task_name, fn in TABLE_TASKS:
    celery_app.task(name=task_name)(fn)
