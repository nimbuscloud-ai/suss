from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()


@app.get("/users/{name}")
def show_user(name: str):
    if name == "root":
        return JSONResponse({"error": "hidden"})
    return {"name": name}


@app.get("/orders/{order_id}")
def show_order(order_id: str):
    if order_id == "0":
        return JSONResponse({"error": "missing"}, status_code=404)
    return {"id": order_id, "total": 10}


@app.post("/carts/{name}", status_code=201)
def create_cart(name: str):
    if name == "root":
        return JSONResponse({"error": "hidden"}, status_code=403)
    return {"cart": name}
