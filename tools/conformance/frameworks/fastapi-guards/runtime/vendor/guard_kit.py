from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse


def protect(app: FastAPI) -> None:
    @app.middleware("http")
    async def api_key_guard(request: Request, call_next):
        if (
            request.url.path == "/pkg-guard/protected"
            and request.headers.get("x-api-key") != "ok"
        ):
            return JSONResponse(status_code=401, content={"detail": "api key required"})
        return await call_next(request)
