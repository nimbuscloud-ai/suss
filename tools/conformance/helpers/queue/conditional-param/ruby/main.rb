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

  def self.enqueue_item(is_urgent)
    queue = "standard-orders"
    queue = "urgent-orders" if is_urgent
    publish(queue)
  end
end
