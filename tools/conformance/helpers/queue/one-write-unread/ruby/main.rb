require "sidekiq"

class WorkJob
  include Sidekiq::Job

  def perform(payload = {})
    payload
  end
end

module App
  def self.orders(given = nil)
    queue = "orders"
    if given
      queue = given
    end
    WorkJob.set(queue: queue).perform_async({ "ok" => true })
  end
end
