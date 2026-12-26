class PagesController < ActionController::API
  ROWS = []

  def events
    if ROWS.empty?
      return render json: { error: "not ready" }, status: :service_unavailable
    end

    render json: { items: ROWS, next: ROWS.first }, status: :ok
  end

  def messages
    if ROWS.empty?
      return render json: { error: "not ready" }, status: :service_unavailable
    end

    if ROWS.length < 50
      return render json: { items: ROWS, page: nil }, status: :ok
    end

    render json: { items: ROWS, page: { next: ROWS.first } }, status: :ok
  end

  def report
    if ROWS.empty?
      return render json: { error: "not ready" }, status: :service_unavailable
    end

    render json: { archive: ROWS.first }, status: :ok
  end

  def archive
    if ROWS.empty?
      return render json: { reason: "not ready" }, status: :service_unavailable
    end

    render json: { total: ROWS.length }, status: :ok
  end

  def account
    render json: { region: "eu" }, status: :ok
  end

  def limits
    render json: { limit: 50 }, status: :ok
  end
end
