class LocalsController < ApplicationController
  def once
    status = "pending"
    render json: { status: status }, status: :ok
  end

  def overwritten
    status = "pending"
    status = "done"
    render json: { status: status }, status: :ok
  end

  def branch
    status = "pending"
    status = "done" if paid?
    render json: { status: status }, status: :ok
  end

  def either
    status = "pending"
    if paid?
      status = "done"
    else
      status = "open"
    end
    render json: { status: status }, status: :ok
  end

  def nowhere
    if paid?
      status = "done"
    else
      status = "open"
    end
    render json: { status: status }, status: :ok
  end

  def later
    status = "pending"
    answer = { status: status }
    status = "done"
    render json: answer, status: :ok
  end

  def pattern
    status, note = ["pending", "none"]
    status = "done" if paid?
    render json: { status: status, note: note }, status: :ok
  end

  def parameter
    render json: { status: status_of("pending", paid?) }, status: :ok
  end

  def counter
    total = 0
    load_parts.each { total += 1 }
    render json: { total: total }, status: :ok
  end

  def flag
    found = false
    load_parts.each { |part| found = true if part == "x" }
    render json: { found: found }, status: :ok
  end

  def list
    rows = []
    rows = ["first"] if paid?
    render json: { rows: rows }, status: :ok
  end

  private

  def paid?
    rand > 0.5
  end

  def load_parts
    rand.to_s.split(".")
  end

  def status_of(status, paid)
    status = "done" if paid
    status
  end
end
