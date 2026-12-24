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

  def self.skip(queue)
    nil
  end

  ACTIONS = { "publish" => method(:publish), "skip" => method(:skip) }

  def self.orders
    publish("orders")
  end

  def self.users(action)
    ACTIONS[action].call("users")
  end
end
