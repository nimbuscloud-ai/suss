module GuardKit
  def self.protect(controller_class)
    controller_class.before_action do
      unless request.headers["X-Api-Key"] == "ok"
        render json: { error: "api key required" }, status: :unauthorized
      end
    end
  end
end
