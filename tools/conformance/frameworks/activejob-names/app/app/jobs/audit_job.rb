class AuditJob < ActiveJob::Base
  def perform(order_id)
    { order_id: order_id }
  end
end
