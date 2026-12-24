require "sidekiq"

class WorkJob
  include Sidekiq::Job

  def perform(payload = {})
    payload
  end
end

module App
  def self.raw_publish(queue)
    WorkJob.set(queue: queue).perform_async({ "ok" => true })
  end

  def self.app_publish(name)
    raw_publish("app-#{name}")
  end

  def self.orders
    app_publish("orders")
  end

  def self.users
    app_publish("users")
  end
end
