from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()


def reply(status: int = 400) -> JSONResponse:
    return JSONResponse(status_code=status, content={"ok": False})


@app.get("/orders")
def get_orders():
    return reply()


@app.get("/users")
def get_users():
    return reply(409)
