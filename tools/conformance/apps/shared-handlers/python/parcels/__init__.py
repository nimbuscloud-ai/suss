"""Other projects install this package and pass it responses of their own."""


def read_parcel(response):
    if response.status_code == 451:
        return None

    return response.json()
