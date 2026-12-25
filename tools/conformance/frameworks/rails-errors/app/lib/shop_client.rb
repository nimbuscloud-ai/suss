require "json"
require "net/http"

class ShopClient
  BASE = ENV.fetch("SHOP_URL", "http://127.0.0.1:3000")

  def routing
    response = Net::HTTP.get_response(URI("#{BASE}/raised/routing"))
    return nil if response.code == "404"

    JSON.parse(response.body)
  end

  def configured
    response = Net::HTTP.get_response(URI("#{BASE}/raised/configured"))
    return nil if response.code == "410"

    JSON.parse(response.body)
  end

  def plain
    response = Net::HTTP.get_response(URI("#{BASE}/raised/plain"))
    return nil if response.code == "500"

    JSON.parse(response.body)
  end

  def not_raised
    response = Net::HTTP.get_response(URI("#{BASE}/raised/not-raised"))
    JSON.parse(response.body)
  end

  def table
    response = Net::HTTP.get_response(URI("#{BASE}/raised/table"))
    return nil if response.code == "404"
    return nil if response.code == "410"

    JSON.parse(response.body)
  end

  def argument
    response = Net::HTTP.get_response(URI("#{BASE}/raised/argument"))
    return nil if response.code == "410"

    JSON.parse(response.body)
  end

  def base_last
    response = Net::HTTP.get_response(URI("#{BASE}/handled/base-last"))
    return nil if response.code == "409"

    JSON.parse(response.body)
  end

  def subclass_last
    response = Net::HTTP.get_response(URI("#{BASE}/handled/subclass-last"))
    return nil if response.code == "412"

    JSON.parse(response.body)
  end

  def parent
    response = Net::HTTP.get_response(URI("#{BASE}/handled/parent"))
    return nil if response.code == "422"

    JSON.parse(response.body)
  end

  def own_status
    response = Net::HTTP.get_response(URI("#{BASE}/handled/own-status"))
    return nil if response.code == "409"

    JSON.parse(response.body)
  end

  def changed
    response = Net::HTTP.get_response(URI("#{BASE}/handled/changed"))
    return nil if response.code == "409"

    JSON.parse(response.body)
  end

  def written_status
    response = Net::HTTP.get_response(URI("#{BASE}/handled/written-status"))
    return nil if response.code == "423"

    JSON.parse(response.body)
  end

  def busy
    response = Net::HTTP.get_response(URI("#{BASE}/handled/busy"))
    return nil if response.code == "503"

    JSON.parse(response.body)
  end

  def broken
    response = Net::HTTP.get_response(URI("#{BASE}/handled/broken"))
    return nil if response.code == "500"

    JSON.parse(response.body)
  end

  def raised_again
    response = Net::HTTP.get_response(URI("#{BASE}/handled/raised-again"))
    return nil if response.code == "500"

    JSON.parse(response.body)
  end

  def ledger
    response = Net::HTTP.get_response(URI("#{BASE}/handled/ledger"))
    return nil if response.code == "503"

    JSON.parse(response.body)
  end

  def cause
    response = Net::HTTP.get_response(URI("#{BASE}/handled/cause"))
    return nil if response.code == "503"

    JSON.parse(response.body)
  end

  def inherited
    response = Net::HTTP.get_response(URI("#{BASE}/handled/inherited"))
    return nil if response.code == "418"

    JSON.parse(response.body)
  end

  def order
    response = Net::HTTP.get_response(URI("#{BASE}/guarded/order"))
    return nil if response.code == "401"

    JSON.parse(response.body)
  end
end
