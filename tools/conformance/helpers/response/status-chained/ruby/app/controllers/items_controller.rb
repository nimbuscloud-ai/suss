class ItemsController < ApplicationController
  def orders
    fail_with(409)
  end

  def users
    fail_with(422)
  end

  private

  def fail_with(status)
    send_status(status)
  end

  def send_status(code)
    render json: { ok: false }, status: code
  end
end
