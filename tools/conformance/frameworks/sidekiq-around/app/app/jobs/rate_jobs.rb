class FetchRatesJob
  include Sidekiq::Job

  def perform(bank)
    ShowRatesJob.perform_async(bank)
  end
end

class ShowRatesJob
  include Sidekiq::Job

  def perform(bank)
  end
end
