class ReturnsController < ActionController::API
  def show
    render json: { id: params[:id] }, status: :ok
  end

  def lines
    render json: { id: params[:id] }, status: :ok
  end
end
