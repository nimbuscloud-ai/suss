class BillingJob < ActiveJob::Base
  self.queue_name_prefix = nil
  queue_as :billing

  def perform(order_id)
    { order_id: order_id }
  end
end
