import os

import requests


def run_exit_in_try() -> None:
    try:
        requests.get("/process-ends-in-a-try/before")
        os._exit(0)
    finally:
        requests.get("/process-ends-in-a-try/after")
