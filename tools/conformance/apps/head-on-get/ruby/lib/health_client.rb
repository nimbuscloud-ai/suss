require "faraday"

class HealthClient
  def get_head_check
    response = Faraday.get("/head-check")
    response.success?
  end

  def head_head_check
    response = Faraday.head("/head-check")
    response.success?
  end
end
