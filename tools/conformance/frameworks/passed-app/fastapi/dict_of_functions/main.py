from fastapi import FastAPI
from dict_of_functions.pages import mounts

app = FastAPI()


@app.get("/orders")
def orders():
    return []


mounts['pages'](app)
