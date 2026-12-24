require "sidekiq"

class WorkJob
  include Sidekiq::Job

  def perform(payload = {})
    payload
  end
end

module Helper
  def self.publish(queue)
    WorkJob.set(queue: queue).perform_async({ "ok" => true })
  end
end
