from flask import redirect
from flask_restx import Api, Resource

api = Api(prefix="/kiosk", title="Ticket kiosk", doc="/kiosk/docs")

tickets = api.namespace("tickets", description="Tickets sold at the kiosk")


class NoSuchTicket(Exception):
    pass


@api.errorhandler(NoSuchTicket)
def report_missing_ticket(error):
    return {"message": "No such ticket"}, 404


@api.route("/passes")
class Passes(Resource):
    def get(self):
        return redirect("/kiosk/tickets/", code=301)


@tickets.route("/")
class TicketList(Resource):
    def get(self):
        return {"tickets": ["a1"]}

    def post(self):
        return {"ticket": "a2"}, 201


@tickets.route("/<ticket_id>")
class Ticket(Resource):
    def get(self, ticket_id):
        if ticket_id != "a1":
            raise NoSuchTicket()

        return {"ticket": ticket_id}
