from flask import Flask
from flask_restx import Api

from . import handled, raised
from .errors import (
    ConflictError,
    DeskError,
    LockError,
    OldPriceError,
    OrderError,
    PriceError,
    RetryError,
    SoldOutError,
    StorageError,
)
from .handlers import add_handlers

app = Flask(__name__)
api = Api(app)
api.add_namespace(raised.ns)
api.add_namespace(handled.ns)
add_handlers(api)


# flask-restx takes the first handler that fits, so a SoldOutError gets 409.
@api.errorhandler(ConflictError)
def on_conflict(error):
    return {"message": "conflict"}, 409


@api.errorhandler(SoldOutError)
def on_sold_out(error):
    return {"message": "sold out"}, 410


@api.errorhandler(OldPriceError)
def on_old_price(error):
    return {"message": "old price"}, 412


@api.errorhandler(PriceError)
def on_price(error):
    return {"message": "wrong price"}, 422


@api.errorhandler(OrderError)
def on_order_error(error):
    return {"message": "order failed"}, error.status


@api.errorhandler(LockError)
def on_lock(error):
    error.status = 423
    return {"message": "locked"}, error.status


@api.errorhandler(StorageError)
def on_storage(error):
    if error.busy:
        return {"message": "busy"}, 503
    raise error


# flask-restx is asked a second time, so the handler for OrderError sends 504.
@api.errorhandler(RetryError)
def on_retry(error):
    raise OrderError(504)


# flask-restx handles the errors of its own routes, so Flask never calls this.
@app.errorhandler(DeskError)
def on_desk_error(error):
    return {"message": "desk closed"}, 418
