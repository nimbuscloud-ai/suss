class ItemsController < ApplicationController
  def orders
    mark_status(201)
    render json: { ok: true }
  end

  def users
    mark_status(202)
    render json: { ok: true }
  end

  private

  def mark_status(code)
    response.status = code
  end
end
