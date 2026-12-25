from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()


def reply(opts: dict[str, int]) -> JSONResponse:
    return JSONResponse(status_code=opts["status"], content={"ok": False})


@app.get("/orders")
def get_orders():
    return reply({"status": 409})


@app.get("/users")
def get_users():
    return reply({"status": 422})
