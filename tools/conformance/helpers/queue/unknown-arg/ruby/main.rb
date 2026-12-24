require "sidekiq"

class WorkJob
  include Sidekiq::Job

  def perform(payload = {})
    payload
  end
end

module App
  def self.publish(queue)
    WorkJob.set(queue: queue).perform_async({ "ok" => true })
  end

  def self.orders
    publish("orders")
  end

  def self.dynamic_send(queue)
    publish(queue)
  end
end
