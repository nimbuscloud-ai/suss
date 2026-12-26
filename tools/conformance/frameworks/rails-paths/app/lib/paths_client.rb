require "json"
require "net/http"

class PathsClient
  def health
    response = Net::HTTP.get_response(URI("/health"))
    JSON.parse(response.body)
  end

  def page_home
    response = Net::HTTP.get_response(URI("/pages/home"))
    JSON.parse(response.body)
  end

  def page_about
    response = Net::HTTP.get_response(URI("/pages/about"))
    JSON.parse(response.body)
  end

  # Every route add_page registers starts with /pages, so /page is never served.
  def bad_page
    response = Net::HTTP.get_response(URI("/page"))
    JSON.parse(response.body)
  end

  def post_package_reports
    response = Net::HTTP.post(URI("/pkg/reports"), "")
    JSON.parse(response.body)
  end

  def mounted_items
    response = Net::HTTP.get_response(URI("/v2/items"))
    JSON.parse(response.body)
  end

  def area_orders
    area = ENV["AREA"]
    response = Net::HTTP.get_response(URI("/api/#{area}/orders"))
    JSON.parse(response.body)
  end

  # No route ends in /lines, whatever AREA is set to.
  def area_lines
    area = ENV["AREA"]
    response = Net::HTTP.get_response(URI("/api/#{area}/lines"))
    JSON.parse(response.body)
  end

  def region_stock
    response = Net::HTTP.get_response(URI("/by-key/#{ENV.fetch("REGION")}/stock"))
    JSON.parse(response.body)
  end

  def pens
    response = Net::HTTP.get_response(URI("/pens"))
    JSON.parse(response.body)
  end
end
