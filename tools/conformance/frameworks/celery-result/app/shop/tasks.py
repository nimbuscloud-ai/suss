from celery import Celery

celery_app = Celery("shop", broker="memory://", backend="cache+memory://")


class SoldOutError(Exception):
    pass


@celery_app.task(name="shop.pack")
def pack(order_id: str) -> dict:
    if order_id == "full":
        raise SoldOutError
    return {"order_id": order_id}
