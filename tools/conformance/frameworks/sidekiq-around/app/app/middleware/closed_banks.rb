# Leaves out every job about a closed bank, because it doesn't yield.
class ClosedBanks
  include Sidekiq::ServerMiddleware

  def call(_job, payload, _queue)
    return if payload["args"].first.start_with?("closed")

    yield
  end
end
