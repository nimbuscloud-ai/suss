class NotFoundError < StandardError; end
class ConflictError < StandardError; end

class ApplicationController < ActionController::API
  rescue_from NotFoundError, with: :render_not_found
  rescue_from ConflictError, with: :render_conflict

  private

  def render_not_found
    render json: { error: "not_found" }, status: :not_found
  end

  def render_conflict
    render json: { error: "conflict" }, status: :conflict
  end
end
