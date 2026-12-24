require "sidekiq"

class WorkJob
  include Sidekiq::Job

  def perform(payload = {})
    payload
  end
end

module App
  def self.publish(name)
    stage = ENV["STAGE"]
    WorkJob.set(queue: "#{stage}-#{name}").perform_async({ "ok" => true })
  end

  def self.orders
    publish("orders")
  end

  def self.users
    publish("users")
  end
end
