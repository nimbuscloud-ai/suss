from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

app = FastAPI()


def reply(status: int) -> JSONResponse:
    return JSONResponse(status_code=status, content={"ok": False})


@app.get("/orders")
def get_orders():
    return reply(409)


@app.get("/dynamic")
def get_dynamic(request: Request):
    return reply(int(request.query_params.get("code", "200")))
