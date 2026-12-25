require "net/http"

class ReceiversClient
  def get_cast_public_send
    response = Net::HTTP.get_response(URI("/cast/public-send"))
    return nil if response.code.to_i == 401

    response.body
  end

  def get_helper_module
    Net::HTTP.get_response(URI("/helper/module")).body
  end

  def get_helper_bound
    Net::HTTP.get_response(URI("/helper/bound")).body
  end

  def get_class_member_item
    Net::HTTP.get_response(URI("/class-member/item")).body
  end

  def get_table_orders
    Net::HTTP.get_response(URI("/table/orders")).body
  end

  def get_table_users
    Net::HTTP.get_response(URI("/table/users")).body
  end

  def get_choice_item
    response = Net::HTTP.get_response(URI("/choice/item"))
    return response.body if response.code.to_i == 201

    response.body
  end
end
