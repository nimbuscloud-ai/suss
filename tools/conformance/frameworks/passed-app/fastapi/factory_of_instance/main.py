from fastapi import FastAPI
from factory_of_instance.pages import create_pages

app = FastAPI()


@app.get("/orders")
def orders():
    return []


pages = create_pages(1)
pages.mount(app)
