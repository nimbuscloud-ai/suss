from fastapi import FastAPI
from module_attribute_typed import pages

app = FastAPI()


@app.get("/orders")
def orders():
    return []


pages.mount_pages(app)
