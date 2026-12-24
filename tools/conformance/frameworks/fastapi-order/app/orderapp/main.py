import os

import uvicorn
from fastapi import FastAPI

from .cross_index import cross_router
from .part1_handlers import register_part1_handlers
from .part1_routers import register_part1_routers
from .part2_registrations import register_part2

app = FastAPI()

register_part1_routers(app)
register_part1_handlers(app)
register_part2(app)
app.include_router(cross_router, prefix="/cross-file")

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", "8000")))
