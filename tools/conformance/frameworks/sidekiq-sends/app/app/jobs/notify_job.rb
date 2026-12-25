class NotifyJob
  include Sidekiq::Job

  def perform(order_id)
    { notified: order_id }
  end
end
