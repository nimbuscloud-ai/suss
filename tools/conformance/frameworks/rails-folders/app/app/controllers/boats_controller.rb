class BoatsController < ActionController::API
  def index
    render json: { boats: 4 }
  end
end
