require "sidekiq"

class WorkJob
  include Sidekiq::Job

  def perform(payload = {})
    payload
  end
end

class QueueClient
  def initialize(prefix)
    @prefix = prefix
  end

  def publish(name)
    WorkJob.set(queue: "#{@prefix}#{name}").perform_async({ "ok" => true })
  end
end

module App
  CLIENT = QueueClient.new("app-")

  def self.orders
    CLIENT.publish("orders")
  end

  def self.users
    CLIENT.publish("users")
  end
end
