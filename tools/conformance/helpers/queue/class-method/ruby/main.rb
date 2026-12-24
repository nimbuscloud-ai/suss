require "sidekiq"

class WorkJob
  include Sidekiq::Job

  def perform(payload = {})
    payload
  end
end

class QueueClient
  def publish(queue)
    WorkJob.set(queue: queue).perform_async({ "ok" => true })
  end
end

module App
  CLIENT = QueueClient.new

  def self.orders
    CLIENT.publish("orders")
  end

  def self.users
    CLIENT.publish("users")
  end
end
