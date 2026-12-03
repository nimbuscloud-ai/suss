require "faraday"

class LockersClient
  BASE = ENV.fetch("LOCKERS_URL", "http://localhost:8080")

  def initialize
    @http = Faraday.new(url: BASE)
  end

  def take_locker(id)
    response = @http.get("/partly/#{id}")
    return false if response.status == 202
    return false if response.status == 404

    true
  end
end
