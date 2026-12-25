import os

from fastapi.responses import JSONResponse


async def send_v1(alt: str = "0"):
    return JSONResponse(status_code=200, content={"version": 1})


async def send_v2(alt: str = "0"):
    if alt == "1":
        return JSONResponse(status_code=201, content={"version": 2, "created": True})
    return JSONResponse(status_code=200, content={"version": 2})


chosen_handler = send_v1
if os.environ.get("USE_V2") == "1":
    chosen_handler = send_v2
