from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()

ROWS: list[str] = []


@app.get("/events")
def fetch_events():
    if len(ROWS) == 0:
        return JSONResponse({"error": "not ready"}, status_code=503)

    return JSONResponse({"items": ROWS, "next": ROWS[0]}, status_code=200)


@app.get("/messages")
def fetch_messages():
    if len(ROWS) == 0:
        return JSONResponse({"error": "not ready"}, status_code=503)

    if len(ROWS) < 50:
        return JSONResponse({"items": ROWS, "page": None}, status_code=200)

    return JSONResponse({"items": ROWS, "page": {"next": ROWS[0]}}, status_code=200)


@app.get("/reports")
def fetch_report():
    if len(ROWS) == 0:
        return JSONResponse({"error": "not ready"}, status_code=503)

    return JSONResponse({"archive": ROWS[0]}, status_code=200)


@app.get("/archives")
def fetch_archive():
    if len(ROWS) == 0:
        return JSONResponse({"reason": "not ready"}, status_code=503)

    return JSONResponse({"total": len(ROWS)}, status_code=200)


@app.get("/accounts")
def fetch_account():
    return JSONResponse({"region": "eu"}, status_code=200)


@app.get("/limits")
def fetch_limits():
    return JSONResponse({"limit": 50}, status_code=200)
