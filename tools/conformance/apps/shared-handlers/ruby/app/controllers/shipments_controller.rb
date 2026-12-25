class ShipmentsController < ActionController::API
  def show
    render json: { id: params[:id] }, status: :ok
  end

  def move
    render json: { id: params[:id] }, status: :ok
  end

  def cancel
    render json: { id: params[:id] }, status: :ok
  end
end
