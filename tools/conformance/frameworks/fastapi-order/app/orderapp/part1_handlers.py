from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse


def _load_item(item_id: str | None) -> dict[str, str]:
    if item_id == "missing":
        raise RuntimeError("item missing")
    return {"id": item_id or "1"}


class Reply:
    def __init__(self) -> None:
        self.status = 400


class Created(Reply):
    def __init__(self) -> None:
        super().__init__()
        self.status = 201


def register_part1_handlers(app: FastAPI) -> None:
    @app.get("/if-status")
    async def if_status(alt: str = "0"):
        code = 200
        if alt == "1":
            code = 202
        return JSONResponse(status_code=code, content={"code": code})

    @app.get("/loop-status")
    async def loop_status(items: str = ""):
        code = 200
        for item in [part for part in items.split(",") if part]:
            if item == "warn":
                code = 202
            if item == "bad":
                code = 422
        return JSONResponse(status_code=code, content={"code": code})

    @app.get("/default-status")
    async def default_status(created: str = "0"):
        code = 201 if created == "1" else None
        if code is None:
            code = 200
        return JSONResponse(status_code=code, content={"code": code})

    @app.get("/overwrite-status")
    async def overwrite_status():
        code = 400
        code = 201
        return JSONResponse(status_code=code, content={"code": code})

    @app.get("/overwrite-both-arms")
    async def overwrite_both_arms(mode: str = "old"):
        code = 500
        if mode == "new":
            code = 201
        else:
            code = 200
        return JSONResponse(status_code=code, content={"code": code})

    @app.get("/overwrite-key")
    async def overwrite_key():
        tier = "guest"
        tier = "member"
        if tier == "guest":
            return JSONResponse(status_code=403, content={"error": "forbidden"})
        return JSONResponse(status_code=200, content={"tier": tier})

    @app.get("/arm-ends")
    async def arm_ends(request: Request):
        code = 200
        if request.headers.get("x-allow") != "1":
            code = 403
            return JSONResponse(status_code=code, content={"error": "denied"})
        return JSONResponse(status_code=code, content={"ok": True})

    @app.get("/try-catch")
    async def try_catch(id: str | None = None):
        code = 500
        try:
            _load_item(id)
            code = 200
        except RuntimeError:
            pass
        return JSONResponse(status_code=code, content={"code": code})

    @app.get("/try-finally")
    async def try_finally(id: str | None = None):
        code = 500
        try:
            _load_item(id)
            code = 200
        except RuntimeError:
            code = 502
        finally:
            code = 202
        return JSONResponse(status_code=code, content={"code": code})

    @app.get("/subclass-field")
    async def subclass_field():
        reply = Created()
        return JSONResponse(status_code=reply.status, content={"status": reply.status})
