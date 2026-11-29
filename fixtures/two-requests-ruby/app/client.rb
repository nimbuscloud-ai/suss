# Methods that make more than one request. Each request a method makes
# is a client of its own; the last helper sends one request twice, so it
# is one client.

require "faraday"

class SprocketClient
  def save_sprocket(sprocket)
    Faraday.post("https://api.example.com/sprockets", sprocket.to_json)
    Faraday.post("https://api.example.com/sprockets/#{sprocket[:id]}/notify")
  end

  def swap_gizmo(gizmo_id)
    gizmo = JSON.parse(Faraday.get("https://api.example.com/gizmos/#{gizmo_id}").body)
    Faraday.put("https://api.example.com/gizmos/#{gizmo_id}", gizmo.merge(swapped: true).to_json).status
  end

  def ping_doohickey
    first = Faraday.post("https://api.example.com/doohickeys/ping")
    return first.status if first.success?

    again = Faraday.post("https://api.example.com/doohickeys/ping")
    again.status
  end
end
