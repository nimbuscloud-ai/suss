from flask_restx import Api

from .errors import LedgerError


# The module with the app calls this with its Api.
def add_handlers(api: Api) -> None:
    @api.errorhandler(LedgerError)
    def ledger_down(error):
        return {"message": "the ledger is down"}, 503
