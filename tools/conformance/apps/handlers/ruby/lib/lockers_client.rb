require "faraday"

class LockersClient
  BASE = ENV.fetch("LOCKERS_URL", "http://localhost:8080")

  def initialize
    @http = Faraday.new(url: BASE)
  end

  def open_locker(id)
    response = @http.get("/nested/#{id}")
    return false if response.status == 404
    return false if response.status == 409

    true
  end
end
