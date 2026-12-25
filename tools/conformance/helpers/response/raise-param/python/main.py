from fastapi import FastAPI, HTTPException

app = FastAPI()


def check(ok: bool, failure: Exception) -> None:
    if not ok:
        raise failure


@app.get("/orders")
def get_orders(fail: str = "0"):
    check(fail != "1", HTTPException(status_code=404, detail="order"))
    return {"ok": True}


@app.get("/users")
def get_users(fail: str = "0"):
    check(fail != "1", HTTPException(status_code=409, detail="user"))
    return {"ok": True}
