from fastapi import FastAPI
from helper import reply

app = FastAPI()


@app.get("/orders")
def get_orders():
    return reply(409)


@app.get("/users")
def get_users():
    return reply(422)
