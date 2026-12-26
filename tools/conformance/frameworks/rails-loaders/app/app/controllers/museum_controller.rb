class MuseumController < ActionController::API
  def health
    render json: { open: true }
  end

  def east_room
    render json: { paintings: 12 }
  end

  def visitors
    render json: { today: 80 }
  end

  def export
    render json: { kind: params[:kind] }
  end

  def ticket_price
    render json: { price: 9 }
  end
end
