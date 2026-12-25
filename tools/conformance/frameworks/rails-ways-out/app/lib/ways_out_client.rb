require "net/http"

class WaysOutClient
  def get_cleanup_override
    response = Net::HTTP.get_response(URI("/cleanup-returns/override"))
    return response.body if response.code.to_i == 202

    nil
  end

  def get_cleanup_log_only
    Net::HTTP.get_response(URI("/cleanup-returns/log-only")).body
  end

  def get_error_rethrow
    response = Net::HTTP.get_response(URI("/error-becomes-another/rethrow"))
    return nil if response.code.to_i == 409

    response.body
  end

  def get_error_cause
    response = Net::HTTP.get_response(URI("/error-becomes-another/cause"))
    return nil if response.code.to_i == 422

    response.body
  end

  def get_loop_run
    response = Net::HTTP.get_response(URI("/loop-without-an-end/run"))
    return nil if response.code.to_i == 404
    return nil if response.code.to_i == 502

    response.body
  end

  def get_loop_stop_iteration
    response = Net::HTTP.get_response(URI("/loop-without-an-end/stop-iteration"))
    return nil if response.code.to_i == 404

    response.body
  end

  def get_continue_retry
    response = Net::HTTP.get_response(URI("/continue-in-a-catch/retry"))
    return nil if response.code.to_i == 503

    response.body
  end
end
