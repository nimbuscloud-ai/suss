class ReceiversController < ApplicationController
  def helper_module
    render json: { via: "module" }, status: :ok
  end

  def helper_bound
    render json: { via: "bound" }, status: :ok
  end

  def class_member_item
    render json: { from: "class-member" }, status: :ok
  end

  def table_orders
    render json: { table: "orders" }, status: :ok
  end

  def table_users
    render json: { table: "users" }, status: :ok
  end
end
