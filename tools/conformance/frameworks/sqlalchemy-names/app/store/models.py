from sqlalchemy import ForeignKey
from sqlalchemy.orm import (
    DeclarativeBase,
    Mapped,
    declared_attr,
    mapped_column,
    relationship,
)


class Base(DeclarativeBase):
    pass


class Order(Base):
    __tablename__ = "legacy_orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str]


class ShopTable:
    @declared_attr.directive
    def __tablename__(cls) -> str:
        return f"shop_{cls.__name__.lower()}s"


class Ticket(ShopTable, Base):
    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str]


class Basket(Base):
    __tablename__ = "baskets"
    id: Mapped[int] = mapped_column(primary_key=True)
    owner: Mapped[str]
    # Its name doesn't say which table it loads.
    items: Mapped[list["OrderLine"]] = relationship("OrderLine")


class OrderLine(Base):
    __tablename__ = "order_lines"
    id: Mapped[int] = mapped_column(primary_key=True)
    basket_id: Mapped[int] = mapped_column(ForeignKey("baskets.id"))
    sku: Mapped[str]
