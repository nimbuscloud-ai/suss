module RouteWrapper
  extend ActiveSupport::Concern

  included do
    around_action :wrap_route, only: [:wrapped_item]
  end

  private

  def wrap_route
    yield
  rescue RuntimeError
    render json: { error: "unavailable" }, status: :service_unavailable
  end
end
