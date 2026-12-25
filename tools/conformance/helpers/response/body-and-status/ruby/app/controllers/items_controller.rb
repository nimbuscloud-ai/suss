class ItemsController < ApplicationController
  def orders
    reply_error(409, "order")
  end

  def users
    reply_error(422, "user")
  end

  private

  def reply_error(status, kind)
    render json: { error: kind, ok: false }, status: status
  end
end
