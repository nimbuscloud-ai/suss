class MoneyController < ActionController::API
  def carrier
    render json: { id: params[:id] }, status: :ok
  end

  def invoice
    render json: { id: params[:id] }, status: :ok
  end

  def payment
    render json: { id: params[:id] }, status: :ok
  end

  def refund
    render json: { id: params[:id] }, status: :ok
  end
end
