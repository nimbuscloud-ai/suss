from functools import wraps

from fastapi.responses import JSONResponse


def try_route(fn):
    @wraps(fn)
    async def wrapped(*args, **kwargs):
        try:
            return await fn(*args, **kwargs)
        except RuntimeError:
            return JSONResponse(status_code=503, content={"error": "unavailable"})

    return wrapped
