from fastapi import FastAPI
from loop_over_list.pages import mounts

app = FastAPI()


@app.get("/orders")
def orders():
    return []


for m in mounts:
    m(app)
