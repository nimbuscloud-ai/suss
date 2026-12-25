from fastapi import FastAPI, Response

app = FastAPI()


def mark_status(response: Response, status: int) -> None:
    response.status_code = status


@app.get("/orders")
def get_orders(response: Response):
    mark_status(response, 201)
    return {"ok": True}


@app.get("/users")
def get_users(response: Response):
    mark_status(response, 202)
    return {"ok": True}
