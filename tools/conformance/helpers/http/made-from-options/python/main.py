import httpx

BASE = "http://127.0.0.1:18765"


def create_mutation(*, path, **options):
    def mutate(payload=None):
        return httpx.request(url=f"{BASE}{path(payload)}", **options)

    return mutate


add_order = create_mutation(method="POST", path=lambda _: "/orders")
remove_order = create_mutation(
    method="DELETE", path=lambda order_id: f"/orders/{order_id}"
)


def create_order():
    return add_order()


def delete_order():
    return remove_order(1)
