class PathsController < ApplicationController
  def health
    render json: { ok: true }
  end

  def page_home
    render json: { page: "home" }
  end

  def page_about
    render json: { page: "about" }
  end

  def package_reports
    render json: { reports: [] }
  end

  def mounted_items
    render json: { items: [] }
  end

  def area_orders
    render json: { orders: [] }
  end

  def region_stock
    render json: { stock: [] }
  end
end
