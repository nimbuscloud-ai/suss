class HandledController < ApplicationController
  include LedgerErrors

  # Rails asks the last rescue_from first, so a SoldOutError gets 409.
  rescue_from SoldOutError do
    render json: { error: "sold out" }, status: 410
  end
  rescue_from ConflictError do
    render json: { error: "conflict" }, status: 409
  end

  rescue_from PriceError do
    render json: { error: "wrong price" }, status: 422
  end
  rescue_from OldPriceError do
    render json: { error: "old price" }, status: 412
  end

  rescue_from OrderError do |error|
    render json: { error: error.message }, status: error.status
  end
  rescue_from LockError, with: :locked
  rescue_from StorageError, with: :no_storage

  # Rails doesn't ask the other handlers about this second error.
  rescue_from RetryError do
    raise ConflictError
  end

  def base_last
    raise SoldOutError if failing?

    render json: { ok: true }
  end

  def subclass_last
    raise OldPriceError if failing?

    render json: { ok: true }
  end

  def parent
    raise PriceError if failing?

    render json: { ok: true }
  end

  def own_status
    raise OrderError.new(409) if failing?

    render json: { ok: true }
  end

  def changed
    if failing?
      error = OrderError.new(404)
      error.status = 409
      raise error
    end

    render json: { ok: true }
  end

  def written_status
    raise LockError.new(404) if failing?

    render json: { ok: true }
  end

  def busy
    raise StorageError.new(true) if failing?

    render json: { ok: true }
  end

  def broken
    raise StorageError.new(false) if failing?

    render json: { ok: true }
  end

  def raised_again
    raise RetryError if failing?

    render json: { ok: true }
  end

  def ledger
    raise LedgerError if failing?

    render json: { ok: true }
  end

  # No handler takes the RuntimeError, so Rails asks about its cause.
  def cause
    begin
      raise LedgerError if failing?
    rescue LedgerError
      raise "no balance"
    end

    render json: { ok: true }
  end

  def inherited
    raise DeskError if failing?

    render json: { ok: true }
  end

  private

  def locked(error)
    error.status = 423
    render json: { error: error.message }, status: error.status
  end

  def no_storage(error)
    raise error unless error.busy

    render json: { error: "busy" }, status: 503
  end
end
