from fastapi import FastAPI
from aliased.pages import mount_pages as go

app = FastAPI()


@app.get("/orders")
def orders():
    return []


go(app)
