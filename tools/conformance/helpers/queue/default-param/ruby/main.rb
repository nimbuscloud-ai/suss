require "sidekiq"

class WorkJob
  include Sidekiq::Job

  def perform(payload = {})
    payload
  end
end

module App
  def self.publish(queue = "orders")
    WorkJob.set(queue: queue).perform_async({ "ok" => true })
  end

  def self.default_orders
    publish
  end

  def self.users
    publish("users")
  end
end
