from fastapi import FastAPI

app = FastAPI()


@app.get("/head-check")
async def head_check():
    return {"ok": True}
