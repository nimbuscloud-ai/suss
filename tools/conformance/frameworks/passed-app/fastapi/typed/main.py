from fastapi import FastAPI
from typed.pages import mount_pages

app = FastAPI()


@app.get("/orders")
def orders():
    return []


mount_pages(app)
