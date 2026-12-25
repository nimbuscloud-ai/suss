from celery import Celery
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from .database import engine
from .models import Basket, Order, Ticket

celery_app = Celery("names", broker="memory://")


@celery_app.task(name="names.create_order")
def create_order(title: str) -> None:
    with Session(engine) as session:
        session.add(Order(title=title))
        session.commit()


@celery_app.task(name="names.list_orders")
def list_orders() -> list[str]:
    with Session(engine) as session:
        return [order.title for order in session.scalars(select(Order)).all()]


@celery_app.task(name="names.create_ticket")
def create_ticket(code: str) -> None:
    with Session(engine) as session:
        session.add(Ticket(code=code))
        session.commit()


@celery_app.task(name="names.list_tickets")
def list_tickets() -> list[str]:
    with Session(engine) as session:
        return [ticket.code for ticket in session.scalars(select(Ticket)).all()]


@celery_app.task(name="names.list_basket_items")
def list_basket_items() -> list[str]:
    with Session(engine) as session:
        baskets = session.scalars(
            select(Basket).options(selectinload(Basket.items))
        ).all()
        return [line.sku for basket in baskets for line in basket.items]
