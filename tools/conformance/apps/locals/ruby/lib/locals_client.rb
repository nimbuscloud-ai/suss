require "faraday"

class LocalsClient
  BASE = "http://localhost:8080"

  def initialize
    @http = Faraday.new(url: BASE) do |f|
      f.request :json
      f.response :json
    end
  end

  def fetch_once
    response = @http.get("/once")
    raise "unexpected status #{response.status}" unless response.status == 200

    response.body["status"]
  end
end
