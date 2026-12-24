from sqlalchemy import select, update
from sqlalchemy.orm import Session

from store.database import ParcelSessions, Sessions, engine
from store.models import Basket, BasketItem, Booking, Invoice, Member, Order, Parcel, Refund
from store.worker import celery_app


class FullyBooked(Exception):
    pass


class LostParcel(Exception):
    pass


# A listener on the parent class fills in the slug.
@celery_app.task(name="store.create_order")
def create_order(title: str) -> None:
    with Session(engine) as session, session.begin():
        session.add(Order(title=title))


# An update statement skips the listeners, so the slug keeps its old value.
@celery_app.task(name="store.rename_orders")
def rename_orders(title: str) -> None:
    with Session(engine) as session, session.begin():
        session.execute(update(Order).where(Order.slug == "green-tea").values(title=title))


# A listener raises for a refund above 100, and nothing is written.
@celery_app.task(name="store.create_refund")
def create_refund(amount: int) -> None:
    with Session(engine) as session, session.begin():
        session.add(Refund(amount=amount))


# Every select of members leaves out the ones with a deleted_at.
@celery_app.task(name="store.list_members")
def list_members() -> list[str]:
    with Session(engine) as session:
        return [member.name for member in session.scalars(select(Member))]


@celery_app.task(name="store.find_members")
def find_members(name: str) -> list[str]:
    with Session(engine) as session:
        found = session.scalars(select(Member).where(Member.name == name))
        return [member.name for member in found]


@celery_app.task(name="store.list_all_members")
def list_all_members() -> list[str]:
    everybody = select(Member).execution_options(with_deleted=True)
    with Session(engine) as session:
        return [member.name for member in session.scalars(everybody)]


# The item is written with the basket that it is added to.
@celery_app.task(name="store.fill_basket")
def fill_basket(sku: str) -> None:
    with Session(engine) as session, session.begin():
        basket = Basket(owner="Ada")
        basket.items.append(BasketItem(sku=sku))
        session.add(basket)


# commit writes the column that changed since the invoice was read.
@celery_app.task(name="store.pay_invoice")
def pay_invoice(invoice_id: int) -> None:
    with Session(engine) as session:
        invoice = session.get(Invoice, invoice_id)
        if invoice is None:
            return

        invoice.status = "paid"
        session.commit()


# The error undoes the write and reaches the caller.
@celery_app.task(name="store.book_and_fail")
def book_and_fail(place: str) -> None:
    with Session(engine) as session, session.begin():
        session.add(Booking(place=place))
        session.flush()
        raise FullyBooked


@celery_app.task(name="store.book")
def book(place: str) -> None:
    with Session(engine) as session, session.begin():
        session.add(Booking(place=place))


@celery_app.task(name="store.book_in_one_step")
def book_in_one_step(place: str) -> None:
    with Sessions.begin() as session:
        session.add(Booking(place=place))


@celery_app.task(name="store.send_parcel")
def send_parcel(address: str) -> None:
    with ParcelSessions() as session, session.begin():
        session.add(Parcel(address=address))


# The parcel is undone. parcel_saved goes out for it anyway, and
# parcel_committed doesn't.
@celery_app.task(name="store.send_parcel_and_fail")
def send_parcel_and_fail(address: str) -> None:
    with ParcelSessions() as session, session.begin():
        session.add(Parcel(address=address))
        session.flush()
        raise LostParcel
