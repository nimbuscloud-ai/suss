from fastapi import FastAPI, HTTPException

app = FastAPI()


def raise_for(kind: str) -> None:
    if kind == "order":
        raise HTTPException(status_code=404, detail="order missing")
    raise HTTPException(status_code=409, detail="user conflict")


@app.get("/orders")
def get_orders(fail: str = "0"):
    if fail == "1":
        raise_for("order")
    return {"ok": True}


@app.get("/users")
def get_users(fail: str = "0"):
    if fail == "1":
        raise_for("user")
    return {"ok": True}
