from fastapi import FastAPI


class ShopApp(FastAPI):
    pass


app = ShopApp()


@app.get("/orders")
def orders():
    return []
