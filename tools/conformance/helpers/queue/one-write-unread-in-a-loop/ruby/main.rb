require "sidekiq"

class WorkJob
  include Sidekiq::Job

  def perform(payload = {})
    payload
  end
end

module App
  def self.orders(given = [])
    queue = "orders"
    given.each do |next_queue|
      queue = next_queue
    end
    WorkJob.set(queue: queue).perform_async({ "ok" => true })
  end
end
