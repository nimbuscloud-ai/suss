class LoopsController < ApplicationController
  include RouteWrapper

  def show_first
    render json: { entry: "first" }, status: :ok
  end

  def show_extra
    render json: { entry: "extra" }, status: :ok
  end

  def wrapped_item
    raise RuntimeError, "boom" if params[:fail] == "1"

    if params[:id] == "missing"
      render json: { error: "not found" }, status: :not_found
      return
    end

    render json: { id: params[:id] || "1" }, status: :ok
  end

  def ping
    render json: { pong: true }, status: :ok
  end

  def rest_info
    render json: { ok: true }, status: :ok
  end
end
