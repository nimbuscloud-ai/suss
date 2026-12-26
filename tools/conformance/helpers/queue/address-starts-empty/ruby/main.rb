require "sidekiq"

class WorkJob
  include Sidekiq::Job

  def perform(payload = {})
    payload
  end
end

module App
  def self.orders(ready)
    queue = nil
    if ready
      queue = "orders"
    end
    WorkJob.set(queue: queue).perform_async({ "ok" => true }) if queue
  end
end
