class OrdersController < ApplicationController
  def enqueue_ship
    Sidekiq::Client.push("class" => "ShipJob", "args" => [params[:order_id]])
    head :accepted
  end

  def enqueue_pack
    PackJob.perform_async(params[:order_id])
    head :accepted
  end

  def enqueue_invoice
    InvoiceJob.perform_async(params[:order_id])
    head :accepted
  end
end
