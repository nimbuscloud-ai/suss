class PackJob
  include Sidekiq::Job

  def perform(order_id)
    NotifyJob.perform_async(order_id)
    { packed: order_id }
  end
end
