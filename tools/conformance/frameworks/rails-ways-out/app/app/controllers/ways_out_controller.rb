class WaysOutController < ApplicationController
  class NotStored < StandardError
    def status
      422
    end
  end

  class ConflictError < StandardError
    def status
      409
    end
  end

  class LoopError < StandardError
    def status
      502
    end
  end

  class UnavailableError < StandardError
    def status
      503
    end
  end

  rescue_from NotStored do |err|
    render json: { error: err.message }, status: 422
  end

  rescue_from ConflictError do |err|
    render json: { error: err.message }, status: 409
  end

  rescue_from LoopError do |err|
    render json: { error: err.message }, status: 502
  end

  rescue_from UnavailableError do |err|
    render json: { error: err.message }, status: 503
  end

  # 1. cleanup-returns: ensure returns 202 vs ensure only logs.
  def cleanup_override
    status = pick_override_status
    render json: { status: status }, status: status
  end

  def cleanup_log_only
    status = pick_log_only_status
    render json: { status: status }, status: status
  end

  # 2. error-becomes-another: rescue NotStored and raise ConflictError (Ruby sets cause),
  #    and a second route rescues ConflictError, reads cause, and sends cause's status.
  def error_rethrow
    translate_store(params[:fail] == "1")
    render json: { ok: true }, status: :ok
  end

  def error_cause
    translate_store(params[:fail] == "1")
    render json: { ok: true }, status: :ok
  rescue ConflictError => err
    if err.cause.is_a?(NotStored)
      render json: { error: err.cause.message }, status: err.cause.status
      return
    end
    raise
  end

  # 3. loop-without-an-end: loop do ending by return/render (200), break (404), or raise (502),
  #    plus a loop do that ends via StopIteration.
  def loop_run
    mode = params[:mode] || "ok"
    loop do
      if mode == "ok"
        render json: { ok: true }, status: :ok
        return
      end
      break if mode == "missing"

      raise LoopError, "loop failed"
    end
    render json: { error: "not found" }, status: :not_found
  end

  def loop_stop_iteration
    items = params[:empty] == "1" ? [] : ["item"]
    enum = items.each
    found = nil
    loop do
      found = enum.next
      break if found == "item"
    end
    if found.nil?
      render json: { error: "empty" }, status: :not_found
      return
    end
    render json: { item: found }, status: :ok
  end

  # 4. continue-in-a-catch: retry up to three times with next in rescue, then re-raise for 503.
  def continue_retry
    succeed_on = (params[:succeedOn] || "1").to_i
    (1..3).each do |attempt|
      begin
        attempt_save(attempt, succeed_on)
        render json: { attempt: attempt }, status: :ok
        return
      rescue UnavailableError
        next if attempt < 3

        raise
      end
    end
  end

  # 5. process-ends-in-a-try: route hit inside begin before exit!().
  def process_ends_before
    render json: { ok: true }, status: :ok
  end

  private

  def pick_override_status
    return 200
  ensure
    return 202
  end

  def pick_log_only_status
    return 200
  ensure
    Rails.logger.debug("cleanup done")
  end

  def store_record(fail)
    raise NotStored, "not stored" if fail
  end

  def translate_store(fail)
    store_record(fail)
  rescue NotStored
    raise ConflictError, "conflict"
  end

  def attempt_save(attempt, succeed_on)
    raise UnavailableError, "try again" if attempt < succeed_on
  end
end
