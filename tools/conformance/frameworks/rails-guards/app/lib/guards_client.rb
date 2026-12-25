require "net/http"

class GuardsClient
  def get_bound_secret
    response = Net::HTTP.get_response(URI("/bound/secret"))
    return nil if response.code.to_i == 403

    response.body
  end

  def get_table_guard_data
    response = Net::HTTP.get_response(URI("/table-guard/data"))
    return nil if response.code.to_i == 401

    response.body
  end

  def get_pkg_protected
    response = Net::HTTP.get_response(URI("/pkg-guard/protected"))
    return nil if response.code.to_i == 401

    response.body
  end
end
