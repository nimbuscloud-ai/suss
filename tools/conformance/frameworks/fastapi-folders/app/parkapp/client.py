import requests


def show_bench(bench_id: int):
    response = requests.get(f"/benches/oak/{bench_id}")
    if response.status_code == 422:
        raise ValueError(bench_id)

    return response.json()


def add_bench():
    return requests.post("/benches/steel/").json()


def show_gate(gate_id: int):
    response = requests.get(f"/gates/north/{gate_id}")
    if response.status_code == 422:
        raise ValueError(gate_id)

    return response.json()


def close_gate(gate_id: int):
    response = requests.delete(f"/gates/south/{gate_id}")
    if response.status_code == 422:
        raise ValueError(gate_id)

    return response.json()


def list_kites():
    return requests.get("/air/kites").json()


def list_lamps():
    return requests.get("/lit/lamps").json()


def list_dim_lamps():
    return requests.get("/dim/lamps").json()


def show_pond(pond_id: int):
    response = requests.get(f"/ponds/{pond_id}")
    if response.status_code == 422:
        raise ValueError(pond_id)

    return response.json()


def list_trails():
    return requests.get("/trails").json()


def list_stalls():
    return requests.get("/market/stalls").json()
