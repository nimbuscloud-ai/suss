module LedgerErrors
  extend ActiveSupport::Concern

  included do
    rescue_from LedgerError, with: :ledger_down
  end

  private

  def ledger_down
    render json: { error: "the ledger is down" }, status: 503
  end
end
