require "json"
require "net/http"

class MuseumClient
  def health
    response = Net::HTTP.get_response(URI("/health"))
    JSON.parse(response.body)
  end

  def east_room
    response = Net::HTTP.get_response(URI("/rooms/east"))
    JSON.parse(response.body)
  end

  def visitors
    response = Net::HTTP.get_response(URI("/reports/visitors"))
    JSON.parse(response.body)
  end

  def csv_export
    response = Net::HTTP.get_response(URI("/exports/csv"))
    JSON.parse(response.body)
  end

  def pdf_export
    response = Net::HTTP.get_response(URI("/exports/pdf"))
    JSON.parse(response.body)
  end

  def ticket_price
    response = Net::HTTP.get_response(URI("/tickets/price"))
    JSON.parse(response.body)
  end

  # No route has this path, and nothing in the routes file can add one there.
  def tours
    response = Net::HTTP.get_response(URI("/tours"))
    JSON.parse(response.body)
  end
end
