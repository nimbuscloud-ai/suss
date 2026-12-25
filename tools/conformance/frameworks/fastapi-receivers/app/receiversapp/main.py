import os

import uvicorn
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request

from . import helpers
from . import table_fill as _table_fill
from .choice import chosen_handler
from .class_member import RouteLoader
from .helpers import setup_imported
from .table import registry

_ = _table_fill

app = FastAPI()


def require_auth(request: Request) -> None:
    if request.headers.get("x-token") != "ok":
        raise HTTPException(status_code=401, detail="unauthorized")


# 1. cast-receiver: getattr lookup on a mounted guarded APIRouter.
cast_router = APIRouter(dependencies=[Depends(require_auth)])


async def cast_getattr():
    return {"form": "getattr"}


getattr(cast_router, "get")("/getattr")(cast_getattr)
app.include_router(cast_router, prefix="/cast")


# 2. helper-from-object: helper via module attribute and via from-import.
helper_router = APIRouter()
helpers.setup_attr(helper_router)
setup_imported(helper_router)
app.include_router(helper_router, prefix="/helper")


# 3. member-added-to-class: class attribute assigned outside the class and called from another file.
class_member_router = APIRouter()
RouteLoader.load(class_member_router)
app.include_router(class_member_router, prefix="/class-member")


# 4. function-put-in-table: dict filled in another file, read via alias and via a class field.
handlers = registry
handlers["orders"](app)


class TableRunner:
    def __init__(self) -> None:
        self.table = registry

    def run(self, target: FastAPI) -> None:
        self.table["users"](target)


TableRunner().run(app)


# 5. export-one-of-two: module variable conditionally assigned one of two handlers.
app.add_api_route("/choice/item", chosen_handler, methods=["GET"])


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", "8000")))
