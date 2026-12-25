require "net/http"

class LoopsClient
  def get_loop_items
    response = Net::HTTP.get_response(URI("/loop/items"))
    return nil if response.code.to_i == 401

    response.body
  end

  def post_loop_item
    response = Net::HTTP.post(URI("/loop/items"), "")
    return nil if response.code.to_i == 401

    response.body
  end

  def get_callback_notes
    response = Net::HTTP.get_response(URI("/cb/notes"))
    return nil if response.code.to_i == 401

    response.body
  end

  def post_callback_note
    response = Net::HTTP.post(URI("/cb/notes-create"), "")
    return nil if response.code.to_i == 401

    response.body
  end

  def get_changed_first
    Net::HTTP.get_response(URI("/changed/first")).body
  end

  def get_changed_extra
    Net::HTTP.get_response(URI("/changed/extra")).body
  end

  def get_wrapped_item(id)
    response = Net::HTTP.get_response(URI("/wrapped/item?id=#{id}"))
    return nil if response.code.to_i == 404
    return nil if response.code.to_i == 503

    response.body
  end

  def get_by_name_ping
    Net::HTTP.get_response(URI("/by-name/ping")).body
  end

  def post_by_name_ping
    Net::HTTP.post(URI("/by-name/ping"), "").body
  end

  def get_rest_info
    Net::HTTP.get_response(URI("/rest/info")).body
  end
end
