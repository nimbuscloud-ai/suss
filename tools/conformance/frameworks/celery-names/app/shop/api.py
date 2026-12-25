from .worker import celery_app


def send_ship(order_id: str) -> None:
    celery_app.send_task("orders.ship", args=[order_id])


def send_charge(order_id: str) -> None:
    celery_app.send_task("billing.charge", args=[order_id])


def send_pack(order_id: str) -> None:
    celery_app.send_task("warehouse.pack", args=[order_id])


def send_invoice(order_id: str) -> None:
    celery_app.send_task("warehouse.invoice", args=[order_id])
