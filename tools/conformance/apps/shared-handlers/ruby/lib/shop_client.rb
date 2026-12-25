require "billing_sdk"
require "faraday"
require "json"

require_relative "parcels"

class ShopClient
  BASE = ENV.fetch("SHOP_URL", "http://localhost:8080")

  def initialize
    @http = Faraday.new(url: BASE)
  end

  def fetch_order(id)
    read_order(@http.get("/orders/#{id}"))
  end

  def rename_order(id, name)
    read_order(@http.put("/orders/#{id}", { name: name }.to_json))
  end

  # The caller tests a status of its own after the handler, and no route sends it.
  def fetch_lines(id)
    response = @http.get("/orders/#{id}/lines")
    lines = read_order(response)
    return [] if response.status == 409

    lines
  end

  def fetch_shipment(id)
    read_shipment(@http.get("/shipments/#{id}"))
  end

  def move_shipment(id)
    read_shipment(@http.put("/shipments/#{id}"))
  end

  # The caller tests the same status as the handler does.
  def cancel_shipment(id)
    response = @http.delete("/shipments/#{id}")
    return "gone" if response.status == 410

    read_shipment(response)
  end

  def fetch_carrier(id)
    read_carrier(@http.get("/carriers/#{id}"))
  end

  def fetch_invoice(id)
    read_invoice(@http.get("/invoices/#{id}"))
  end

  # This caller sends its request through a library.
  def pay_invoice(id)
    read_invoice(BillingSdk.post("/invoices/#{id}/pay"))
  end

  def fetch_payment(id)
    read_payment(@http.get("/payments/#{id}"))
  end

  def fetch_refund(id)
    read_refund(@http.get("/refunds/#{id}"))
  end

  def fetch_parcel(id)
    Parcels.read_parcel(@http.get("/parcels/#{id}"))
  end

  def fetch_return(id)
    get_return("/returns/#{id}")
  end

  def fetch_return_lines(id)
    get_return("/returns/#{id}/lines")
  end

  private

  # Two callers. Only the PUT sends the 422.
  def read_order(response)
    return nil if response.status == 422

    JSON.parse(response.body)
  end

  # Two callers, and neither route sends the 410.
  def read_shipment(response)
    return nil if response.status == 410

    JSON.parse(response.body)
  end

  # One caller.
  def read_carrier(response)
    return nil if response.status == 409

    JSON.parse(response.body)
  end

  def read_invoice(response)
    return nil if response.status == 402

    JSON.parse(response.body)
  end

  # Two handlers pass the response on to a third.
  def read_payment(response)
    return nil if response.status == 402

    read_reply(response)
  end

  def read_refund(response)
    return nil if response.status == 409

    read_reply(response)
  end

  def read_reply(response)
    return nil if response.status == 423

    JSON.parse(response.body)
  end

  # The helper sends the request and tests the status.
  def get_return(path)
    response = @http.get(path)
    return nil if response.status == 424

    JSON.parse(response.body)
  end
end
