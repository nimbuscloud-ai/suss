class UnknownBank < StandardError; end

# A job about a bank that isn't in the list fails before it runs.
class KnownBanks
  include Sidekiq::ServerMiddleware

  def call(_job, payload, _queue)
    raise UnknownBank unless %w[open closed].include?(payload["args"].first)

    yield
  end
end
