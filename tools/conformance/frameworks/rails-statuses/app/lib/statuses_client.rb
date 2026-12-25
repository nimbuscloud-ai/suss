require "net/http"

class StatusesClient
  BASE = ENV.fetch("STATUS_URL", "http://127.0.0.1:3000")

  def endless(id)
    response = Net::HTTP.get_response(URI("#{BASE}/endless/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def or_return(id)
    response = Net::HTTP.get_response(URI("#{BASE}/or-return/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def unless_else(id)
    response = Net::HTTP.get_response(URI("#{BASE}/unless-else/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def block_return(id)
    response = Net::HTTP.get_response(URI("#{BASE}/block-return/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def loop_break(id)
    response = Net::HTTP.get_response(URI("#{BASE}/loop-break/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def retries(id)
    response = Net::HTTP.get_response(URI("#{BASE}/retries/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def begin_else(id)
    response = Net::HTTP.get_response(URI("#{BASE}/begin-else/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def ensure_return(id)
    response = Net::HTTP.get_response(URI("#{BASE}/ensure-return/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def case_in(id)
    response = Net::HTTP.get_response(URI("#{BASE}/case-in/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def if_value(id)
    response = Net::HTTP.get_response(URI("#{BASE}/if-value/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def if_value_return(id)
    response = Net::HTTP.get_response(URI("#{BASE}/if-value-return/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def case_value(id)
    response = Net::HTTP.get_response(URI("#{BASE}/case-value/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def begin_value(id)
    response = Net::HTTP.get_response(URI("#{BASE}/begin-value/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def rescue_modifier(id)
    response = Net::HTTP.get_response(URI("#{BASE}/rescue-modifier/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def catch_throw(id)
    response = Net::HTTP.get_response(URI("#{BASE}/catch-throw/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def break_value(id)
    response = Net::HTTP.get_response(URI("#{BASE}/break-value/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def block_writes(id)
    response = Net::HTTP.get_response(URI("#{BASE}/block-writes/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def changed_in_arm(id)
    response = Net::HTTP.get_response(URI("#{BASE}/changed-in-arm/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def changed_by_modifier(id)
    response = Net::HTTP.get_response(URI("#{BASE}/changed-by-modifier/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def or_equals(id)
    response = Net::HTTP.get_response(URI("#{BASE}/or-equals/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def unpacked(id)
    response = Net::HTTP.get_response(URI("#{BASE}/unpacked/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def two_targets(id)
    response = Net::HTTP.get_response(URI("#{BASE}/two-targets/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end

  def last_status(id)
    response = Net::HTTP.get_response(URI("#{BASE}/last-status/#{id}"))
    response.is_a?(Net::HTTPSuccess)
  end
end
