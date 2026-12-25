import requests


def get_cleanup_override():
    response = requests.get("/cleanup-returns/override")
    if response.status_code == 202:
        return response.json()
    return None


def get_cleanup_log_only():
    return requests.get("/cleanup-returns/log-only").json()


def get_error_rethrow():
    response = requests.get("/error-becomes-another/rethrow")
    if response.status_code == 409:
        return None
    return response.json()


def get_error_cause():
    response = requests.get("/error-becomes-another/cause")
    if response.status_code == 422:
        return None
    return response.json()


def get_loop_run():
    response = requests.get("/loop-without-an-end/run")
    if response.status_code == 404:
        return None
    if response.status_code == 502:
        return None
    return response.json()


def get_continue_retry():
    response = requests.get("/continue-in-a-catch/retry")
    if response.status_code == 503:
        return None
    return response.json()
