"""The bodies the parcel service sends, one field each."""

from typing import Literal, NewType, NotRequired, Optional, TypedDict

from pydantic import BaseModel

from parcels.lookalike import Shade
from parcels.statuses import (
    Access,
    Delivery,
    Kind,
    ParcelStatus,
    Priority,
    Speed,
    Stage,
)

UserId = NewType("UserId", int)


class ParcelRead(BaseModel):
    id: int
    status: ParcelStatus


class StageRead(BaseModel):
    stage: Stage


class KindRead(BaseModel):
    kind: Kind


class PriorityRead(BaseModel):
    priority: Priority


class SpeedRead(BaseModel):
    speed: Speed


class DeliveryRead(BaseModel):
    delivery: Delivery


class AccessRead(BaseModel):
    access: Access


class ShadeRead(BaseModel):
    shade: Shade


class LiteralStatusRead(BaseModel):
    status: Literal["waiting", "sent"]


class SentParcelRead(BaseModel):
    status: Literal[ParcelStatus.sent]


class MaybeStatusRead(BaseModel):
    status: Optional[Literal["waiting", "sent"]]


class ParcelSummary(TypedDict, total=False):
    id: int


class ParcelNote(TypedDict):
    id: int
    note: NotRequired[str]


class PairRead(BaseModel):
    pair: tuple[int, str]


class OwnerRead(BaseModel):
    owner: UserId


class TagsRead(BaseModel):
    tags: list[str] | None
