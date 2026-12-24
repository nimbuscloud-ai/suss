from fastapi import FastAPI
from factory_function.pages import create_pages

app = FastAPI()


@app.get("/orders")
def orders():
    return []


create_pages(1)(app)
