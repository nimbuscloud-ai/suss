require "pg"

module App
  def self.load_row(domain, kind)
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM #{domain}_#{kind} WHERE id = $1", ["1"])
  end

  def self.order_items
    load_row("orders", "items")
  end

  def self.user_events
    load_row("users", "events")
  end
end
