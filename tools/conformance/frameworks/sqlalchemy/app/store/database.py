from sqlalchemy import create_engine
from sqlalchemy.event import listens_for
from sqlalchemy.orm import Session, sessionmaker, with_loader_criteria

from store.models import Member, Parcel, Refund, Slugged
from store.notices import parcel_committed, parcel_saved

engine = create_engine("sqlite://")
Sessions = sessionmaker(engine)
ParcelSessions = sessionmaker(engine)


class AmountTooHigh(Exception):
    pass


@listens_for(Slugged, "before_insert", propagate=True)
def set_slug(_mapper, _connection, target):
    target.slug = target.title.lower().replace(" ", "-")


@listens_for(Refund, "before_insert")
def check_amount(_mapper, _connection, refund):
    if refund.amount > 100:
        raise AmountTooHigh


@listens_for(Session, "do_orm_execute")
def leave_out_deleted_members(state):
    if state.is_select and not state.execution_options.get("with_deleted", False):
        state.statement = state.statement.options(
            with_loader_criteria(Member, Member.deleted_at.is_(None))
        )


@listens_for(Parcel, "after_insert")
def tell_saved(_mapper, _connection, parcel):
    parcel_saved.delay(parcel.id)


@listens_for(ParcelSessions, "after_commit")
def tell_committed(_session):
    parcel_committed.delay()
