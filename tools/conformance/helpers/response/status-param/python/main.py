from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()


def reply(status: int) -> JSONResponse:
    return JSONResponse(status_code=status, content={"ok": False})


@app.get("/orders")
def get_orders():
    return reply(409)


@app.get("/users")
def get_users():
    return reply(422)
