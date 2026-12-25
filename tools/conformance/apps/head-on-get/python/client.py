import httpx


def get_head_check() -> bool:
    response = httpx.get("/head-check")
    return response.is_success


def head_head_check() -> bool:
    response = httpx.head("/head-check")
    return response.is_success
