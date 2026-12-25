# The callback stops this job for a closed bank, and only this one.
class FetchRatesJob < ActiveJob::Base
  before_perform :stop_while_closed

  def perform(bank)
    ShowRatesJob.perform_later(bank)
  end

  private

  def stop_while_closed
    throw :abort if arguments.first == "closed"
  end
end

class ShowRatesJob < ActiveJob::Base
  def perform(bank)
  end
end
