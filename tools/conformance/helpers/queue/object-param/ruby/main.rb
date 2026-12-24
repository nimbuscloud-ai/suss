require "sidekiq"

class WorkJob
  include Sidekiq::Job

  def perform(payload = {})
    payload
  end
end

module App
  def self.publish(options)
    WorkJob.set(queue: options[:queue]).perform_async({ "ok" => true })
  end

  def self.orders
    publish({ queue: "orders" })
  end

  def self.users
    publish({ queue: "users" })
  end
end
