require "net/http"

class ExitScript
  def run_exit_in_try
    Net::HTTP.get_response(URI("/process-ends-in-a-try/before"))
    exit!(0)
  ensure
    Net::HTTP.get_response(URI("/process-ends-in-a-try/after"))
  end

  def run_only_exit_in_try
    exit!(0)
  ensure
    Net::HTTP.get_response(URI("/process-ends-in-a-try/after"))
  end
end
