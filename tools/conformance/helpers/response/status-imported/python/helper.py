from fastapi.responses import JSONResponse


def reply(status: int) -> JSONResponse:
    return JSONResponse(status_code=status, content={"ok": False})
