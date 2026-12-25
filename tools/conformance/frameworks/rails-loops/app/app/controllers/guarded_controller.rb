class GuardedController < ApplicationController
  before_action :require_auth

  def list_items
    render json: { items: [] }, status: :ok
  end

  def create_item
    render json: { created: true }, status: :created
  end

  def list_notes
    render json: { notes: [] }, status: :ok
  end

  def create_note
    render json: { created: true }, status: :created
  end

  private

  def require_auth
    return if request.headers["X-Token"] == "ok"

    render json: { error: "unauthorized" }, status: :unauthorized
  end
end
