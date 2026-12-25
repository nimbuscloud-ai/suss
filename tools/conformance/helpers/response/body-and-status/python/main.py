from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()


def reply_error(status: int, kind: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": kind, "ok": False})


@app.get("/orders")
def get_orders():
    return reply_error(409, "order")


@app.get("/users")
def get_users():
    return reply_error(422, "user")
