class Missing(Exception):
    pass


class Stuck(Exception):
    pass


LOCKERS = {"a": "free", "b": "stuck"}


def find(locker_id):
    if locker_id not in LOCKERS:
        raise Missing()
    return LOCKERS[locker_id]


def take(locker_id):
    state = find(locker_id)
    if state == "stuck":
        raise Stuck()
    return state


def find_or_none(locker_id):
    try:
        return find(locker_id)
    except Missing:
        return None
