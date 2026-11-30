"""The enums the parcel service's responses use, one per way of writing one."""

from enum import Enum, Flag, IntEnum, StrEnum, auto


class ParcelStatus(StrEnum):
    waiting = "waiting"
    sent = "sent"


class BaseStatus(StrEnum):
    pass


class Stage(BaseStatus):
    packed = "packed"
    shipped = "shipped"


class Kind(str, Enum):
    box = "box"
    letter = "letter"


class Priority(IntEnum):
    low = 1
    high = 2


class Speed(StrEnum):
    FAST = auto()
    SLOW = auto()


def courier_code():
    return input()


class Delivery(str, Enum):
    waiting = "waiting"
    handed_over = courier_code()


class Access(Flag):
    read = auto()
    write = auto()
