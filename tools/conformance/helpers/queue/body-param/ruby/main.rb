require "sidekiq"

class WorkJob
  include Sidekiq::Job

  def perform(payload = {})
    payload
  end
end

module App
  def self.publish(queue, body)
    WorkJob.set(queue: queue).perform_async(body)
  end

  def self.enqueue_order
    publish("orders", { "orderId" => "o-1", "total" => 42 })
  end

  def self.enqueue_user
    publish("users", { "userId" => "u-1", "active" => true })
  end
end
