class ParcelsController < ActionController::API
  def show
    render json: { id: params[:id] }, status: :ok
  end
end
