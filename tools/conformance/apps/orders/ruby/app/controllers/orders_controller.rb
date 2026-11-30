require "pg"
require "securerandom"

class OrdersController < ApplicationController
  def create
    quantity = params[:quantity]
    if quantity < 1
      render json: { error: "quantity must be at least 1" }, status: :bad_request
      return
    end

    id = SecureRandom.uuid
    insert_order(id, quantity)
    render json: { id: id, quantity: quantity }, status: :created
  end

  def create_express
    id = SecureRandom.uuid
    insert_order(id, params[:quantity])
    render json: { id: id, quantity: params[:quantity] }, status: :created
  end

  def show
    result = connection.exec_params("SELECT id, quantity FROM orders WHERE id = $1", [params[:id]])
    if result.ntuples.zero?
      render json: { error: "not found" }, status: :not_found
      return
    end

    row = result.first
    render json: { id: row["id"], quantity: row["quantity"] }, status: :ok
  end

  private

  def insert_order(id, quantity)
    connection.exec_params("INSERT INTO orders (id, quantity) VALUES ($1, $2)", [id, quantity])
  end

  def connection
    @connection ||= PG.connect(ENV.fetch("DATABASE_URL"))
  end
end
