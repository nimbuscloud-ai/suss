from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()


def send_status(code: int) -> JSONResponse:
    return JSONResponse(status_code=code, content={"ok": False})


def fail_with(status: int) -> JSONResponse:
    return send_status(status)


@app.get("/orders")
def get_orders():
    return fail_with(409)


@app.get("/users")
def get_users():
    return fail_with(422)
