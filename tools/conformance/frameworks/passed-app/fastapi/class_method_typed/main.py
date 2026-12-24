from fastapi import FastAPI
from class_method_typed.pages import Pages

app = FastAPI()


@app.get("/orders")
def orders():
    return []


pages = Pages(1)
pages.mount(app)
