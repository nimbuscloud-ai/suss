require "json"
require "net/http"

class HarborClient
  def health
    response = Net::HTTP.get_response(URI("/health"))
    JSON.parse(response.body)
  end

  def ferries
    response = Net::HTTP.get_response(URI("/ferries"))
    JSON.parse(response.body)
  end

  def tides
    response = Net::HTTP.get_response(URI("/tides"))
    JSON.parse(response.body)
  end

  def boats
    response = Net::HTTP.get_response(URI("/boats"))
    JSON.parse(response.body)
  end

  def cranes
    response = Net::HTTP.get_response(URI("/north/cranes"))
    JSON.parse(response.body)
  end

  def ropes
    response = Net::HTTP.get_response(URI("/south/ropes"))
    JSON.parse(response.body)
  end

  def free_berths
    response = Net::HTTP.get_response(URI("/berths/free"))
    JSON.parse(response.body)
  end

  # The loop over config/routes passes over this file, so Rails has no such route.
  def drafts
    response = Net::HTTP.get_response(URI("/drafts"))
    JSON.parse(response.body)
  end
end
