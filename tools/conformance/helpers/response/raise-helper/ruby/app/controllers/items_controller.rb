class ItemsController < ApplicationController
  def orders
    raise_for("order") if params[:fail] == "1"
    render json: { ok: true }
  end

  def users
    raise_for("user") if params[:fail] == "1"
    render json: { ok: true }
  end

  private

  def raise_for(kind)
    if kind == "order"
      raise NotFoundError
    end
    raise ConflictError
  end
end
