require "faraday"
require "json"

class PagesClient
  BASE = ENV.fetch("PAGES_URL", "http://localhost:8080")

  def initialize
    @http = Faraday.new(url: BASE)
  end

  # The loop reads `cursor` after its body, so the path that raises doesn't.
  def fetch_events
    items = []
    cursor = ""
    begin
      response = @http.get("/events", nil, { "cursor" => cursor })
      data = JSON.parse(response.body)
      raise data["error"] if response.status == 503

      items.concat(data["items"])
      cursor = data["next"]
    end while cursor

    items
  end

  # The server sends `page: null` on the last page.
  def fetch_messages(loader)
    response = @http.get("/messages")
    data = JSON.parse(response.body)
    raise data["error"] if response.status == 503

    cursor = data.dig("page", "next")
    loader.call(cursor) if cursor
    data["items"]
  end

  # One name has a value from the first response, then one from the second.
  def fetch_archive
    value = ""
    report = @http.get("/reports")
    first = JSON.parse(report.body)
    raise first["error"] if report.status == 503

    value = first["archive"]
    archive = @http.get("/archives", nil, { "cursor" => value })
    second = JSON.parse(archive.body)
    raise second["reason"] if archive.status == 503

    value = second["total"]
    value
  end

  # Both responses, and both bodies, have the same name.
  def fetch_limits
    response = @http.get("/accounts")
    data = JSON.parse(response.body)
    response = @http.get("/limits", nil, { "region" => data["region"] })
    data = JSON.parse(response.body)
    data["limit"]
  end
end
