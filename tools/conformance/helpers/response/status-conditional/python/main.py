from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()


def reply(status: int) -> JSONResponse:
    return JSONResponse(status_code=status, content={"ok": status < 400})


@app.get("/orders")
def get_orders(active: str = "0"):
    code = 200 if active == "1" else 409
    return reply(code)


@app.get("/users")
def get_users(active: str = "0"):
    code = 200 if active == "1" else 422
    return reply(code)
