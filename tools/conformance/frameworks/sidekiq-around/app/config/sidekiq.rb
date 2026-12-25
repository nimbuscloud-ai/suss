require "sidekiq"

require_relative "../app/middleware/closed_banks"
require_relative "../app/middleware/known_banks"

# prepend puts KnownBanks in front, so it runs before ClosedBanks.
Sidekiq.configure_server do |config|
  config.server_middleware do |chain|
    chain.add ClosedBanks
    chain.prepend KnownBanks
  end
end
