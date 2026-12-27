import httpx


class ApiClient:
    def __init__(self, host: str):
        self.host = host

    def load(self, **options):
        return self.request(**{**options, "method": "GET"})

    def remove(self, **options):
        return self.request(**{**options, "method": "DELETE"})

    def request(self, endpoint: str, **rest):
        return httpx.request(url=self.get_url(endpoint), **rest)

    def get_url(self, endpoint: str):
        return f"{self.host}{endpoint}"


_instance = None


def configure(host: str):
    global _instance
    _instance = ApiClient(host)


def get_instance():
    if _instance is None:
        raise RuntimeError("Call configure() first")
    return _instance


configure("http://127.0.0.1:18765")


def orders():
    return get_instance().load(endpoint="/orders")


def delete_order():
    return get_instance().remove(endpoint="/orders/1")
