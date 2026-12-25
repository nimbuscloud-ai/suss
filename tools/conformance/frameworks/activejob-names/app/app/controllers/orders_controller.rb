class OrdersController < ApplicationController
  def enqueue_ship
    ShipJob.perform_later(params[:order_id])
    head :accepted
  end

  def enqueue_audit
    AuditJob.perform_later(params[:order_id])
    head :accepted
  end

  def enqueue_billing
    BillingJob.perform_later(params[:order_id])
    head :accepted
  end
end
