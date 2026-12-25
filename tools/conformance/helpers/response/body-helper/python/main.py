from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()


def not_found(kind: str) -> dict[str, str]:
    return {"error": f"{kind}_not_found", "kind": kind}


@app.get("/orders")
def get_orders():
    return JSONResponse(status_code=404, content=not_found("order"))


@app.get("/users")
def get_users():
    return JSONResponse(status_code=404, content=not_found("user"))
