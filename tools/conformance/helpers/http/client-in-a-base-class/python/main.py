import httpx


class Routes:
    orders = "/orders"

    @staticmethod
    def order_id(order_id: int):
        return f"/orders/{order_id}"


def safe(send, url: str):
    try:
        return send(url)
    except httpx.HTTPError:
        return None


class Requests:
    def __init__(self, client: httpx.Client):
        self.client = client

    def load(self, url: str):
        return self.client.get(url)

    def remove(self, url: str):
        return safe(self.client.delete, url)


class BaseApi:
    def __init__(self, requests: Requests):
        self.requests = requests


class OrdersApi(BaseApi):
    def orders(self):
        return self.requests.load(Routes.orders)

    def delete_order(self, order_id: int):
        return self.requests.remove(Routes.order_id(order_id))


api = OrdersApi(Requests(httpx.Client(base_url="http://127.0.0.1:18765")))


def orders():
    return api.orders()


def delete_order():
    return api.delete_order(1)
