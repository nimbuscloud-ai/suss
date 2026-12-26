from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

app = FastAPI()


@app.get("/orders/{id}")
def fetch_order(request: Request):
    return JSONResponse({"id": request.path_params["id"]}, status_code=200)


@app.put("/orders/{id}")
def rename_order(request: Request):
    if len(request.path_params["id"]) > 50:
        return JSONResponse({"error": "too long"}, status_code=422)

    return JSONResponse({"id": request.path_params["id"]}, status_code=200)


@app.get("/orders/{id}/lines")
def fetch_lines(request: Request):
    return JSONResponse({"id": request.path_params["id"]}, status_code=200)


@app.get("/shipments/{id}")
def fetch_shipment(request: Request):
    return JSONResponse({"id": request.path_params["id"]}, status_code=200)


@app.put("/shipments/{id}")
def move_shipment(request: Request):
    return JSONResponse({"id": request.path_params["id"]}, status_code=200)


@app.delete("/shipments/{id}")
def cancel_shipment(request: Request):
    return JSONResponse({"id": request.path_params["id"]}, status_code=200)


@app.get("/carriers/{id}")
def fetch_carrier(request: Request):
    return JSONResponse({"id": request.path_params["id"]}, status_code=200)


@app.get("/invoices/{id}")
def fetch_invoice(request: Request):
    return JSONResponse({"id": request.path_params["id"]}, status_code=200)


@app.get("/payments/{id}")
def fetch_payment(request: Request):
    return JSONResponse({"id": request.path_params["id"]}, status_code=200)


@app.get("/refunds/{id}")
def fetch_refund(request: Request):
    return JSONResponse({"id": request.path_params["id"]}, status_code=200)


@app.get("/parcels/{id}")
def fetch_parcel(request: Request):
    return JSONResponse({"id": request.path_params["id"]}, status_code=200)


@app.get("/returns/{id}")
def fetch_return(request: Request):
    return JSONResponse({"id": request.path_params["id"]}, status_code=200)


@app.get("/returns/{id}/lines")
def fetch_return_lines(request: Request):
    return JSONResponse({"id": request.path_params["id"]}, status_code=200)
