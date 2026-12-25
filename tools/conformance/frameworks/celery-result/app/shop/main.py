from fastapi import FastAPI, HTTPException

from .tasks import SoldOutError, pack

app = FastAPI()


# get() raises the error that the task raised in the worker.
@app.get("/packed/{order_id}")
def packed(order_id: str):
    return pack.delay(order_id).get(timeout=10)


@app.get("/checked/{order_id}")
def checked(order_id: str):
    try:
        return pack.delay(order_id).get(timeout=10)
    except SoldOutError:
        raise HTTPException(status_code=409)
