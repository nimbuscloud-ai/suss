from fastapi import FastAPI
from factory_of_instance_direct.pages import create_pages

app = FastAPI()


@app.get("/orders")
def orders():
    return []


create_pages(1).mount(app)
