require "sidekiq"

class WorkJob
  include Sidekiq::Job

  def perform(payload = {})
    payload
  end
end

module App
  def self.publish(domain, action)
    WorkJob.set(queue: "#{domain}-#{action}").perform_async({ "ok" => true })
  end

  def self.create_order
    publish("orders", "create")
  end

  def self.delete_user
    publish("users", "delete")
  end
end
