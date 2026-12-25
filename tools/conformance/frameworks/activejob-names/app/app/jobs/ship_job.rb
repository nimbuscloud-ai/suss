class ShipJob < ActiveJob::Base
  queue_as :orders

  def perform(order_id)
    { order_id: order_id }
  end
end
