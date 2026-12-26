require "sidekiq"

class WorkJob
  include Sidekiq::Job

  def perform(payload = {})
    payload
  end
end

module App
  def self.plain(queue)
    WorkJob.set(queue: queue).perform_async({ "ok" => true })
  end

  def self.prefixed(queue)
    WorkJob.set(queue: "v2-#{queue}").perform_async({ "ok" => true })
  end

  def self.with_default(queue, fn = method(:plain))
    fn.call(queue)
  end

  def self.orders
    with_default("orders")
  end

  def self.users
    with_default("users", method(:prefixed))
  end
end
