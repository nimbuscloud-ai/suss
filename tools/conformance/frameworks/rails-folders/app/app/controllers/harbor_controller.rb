class HarborController < ActionController::API
  def show
    render json: { open: true }
  end
end
