require "net/http"

class Audit
  def self.record
    Net::HTTP.get(URI("https://api.example.com/audit"))
  end
end
