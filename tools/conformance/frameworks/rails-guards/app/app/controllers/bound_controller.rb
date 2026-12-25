class BoundController < ApplicationController
  REQUIRE_ROLE = ->(role, controller) do
    unless controller.request.headers["X-Role"] == role
      controller.render json: { error: "forbidden" }, status: :forbidden
    end
  end

  ADMIN_GUARD = REQUIRE_ROLE.curry.call("admin")

  before_action { ADMIN_GUARD.call(self) }

  def secret
    render json: { secret: true }, status: :ok
  end
end
