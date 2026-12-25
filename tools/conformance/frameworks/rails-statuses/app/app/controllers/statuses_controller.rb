# One action for each way a Ruby method can decide which status it sends.
class StatusesController < ApplicationController
  ROWS = { "1" => :a }.freeze

  # Which statement ends the action.

  def endless = head(204)

  def or_return
    row = ROWS[params[:id]] or return head(404)
    render json: { row: row }, status: 200
  end

  def unless_else
    unless params[:id] == "1"
      head 404
    else
      head 200
    end
  end

  def block_return
    ROWS.each_key { |key| return head(409) if key == params[:id] }
    head 200
  end

  def loop_break
    tries = 0
    loop do
      tries += 1
      break if tries.to_s == params[:id]
      return head(503) if tries > 3
    end
    head 200
  end

  def retries
    tries = 0
    begin
      tries += 1
      raise ArgumentError, "busy" if tries < params[:id].to_i
    rescue ArgumentError
      retry if tries < 3
      return head(503)
    end
    head 200
  end

  def begin_else
    begin
      ROWS.fetch(params[:id])
    rescue KeyError
      head 404
    else
      head 201
    ensure
      nil
    end
  end

  def ensure_return
    head 404
    return
  ensure
    return
  end

  def case_in
    case { id: params[:id] }
    in { id: "1" }
      head 200
    in { id: "2" | "3" }
      head 422
    end
  end

  # Which status a name has when the action sends it.

  def if_value
    code = if params[:id] == "1" then 200 else 402 end
    head code
  end

  def if_value_return
    code = if params[:id] == "1" then 200 else return head(402) end
    head code
  end

  def case_value
    code = case params[:id]
           when "1" then 200
           when "2", "3" then 409
           else 410
           end
    head code
  end

  def begin_value
    code = begin
      ROWS.fetch(params[:id])
      200
    rescue KeyError
      404
    end
    head code
  end

  def rescue_modifier
    code = ROWS.fetch(params[:id]) && 200 rescue 404
    head code
  end

  def catch_throw
    code = catch(:done) do
      throw :done, 409 if params[:id] == "1"
      200
    end
    head code
  end

  def break_value
    code = [404, 409].each { |one| break one if params[:id] == "1" }
    code = 410 if code.is_a?(Array)
    head code
  end

  def block_writes
    code = 200
    ROWS.each_key { |key| code = 409 if key == params[:id] }
    head code
  end

  def changed_in_arm
    code = 404
    if params[:id] == "1"
      code = 410
    end
    head code
  end

  def changed_by_modifier
    code = 404
    code = 410 if params[:id] == "1"
    head code
  end

  def or_equals
    code = nil
    code ||= 409
    head code
  end

  def unpacked
    code, why = 409, "taken"
    render json: { why: why }, status: code
  end

  def two_targets
    first = second = 409
    render json: { first: first }, status: second
  end

  def last_status
    response.status = 201
    response.status = 202 if params[:id] == "1"
    render json: {}
  end
end
