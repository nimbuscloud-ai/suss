class ItemsController < ApplicationController
  def orders
    render json: not_found("order"), status: 404
  end

  def users
    render json: not_found("user"), status: 404
  end

  private

  def not_found(kind)
    { error: "#{kind}_not_found", kind: kind }
  end
end
