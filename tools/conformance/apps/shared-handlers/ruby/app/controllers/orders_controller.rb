class OrdersController < ActionController::API
  def show
    render json: { id: params[:id] }, status: :ok
  end

  def rename
    if params[:id].length > 50
      return render json: { error: "too long" }, status: :unprocessable_entity
    end

    render json: { id: params[:id] }, status: :ok
  end

  def lines
    render json: { id: params[:id] }, status: :ok
  end
end
