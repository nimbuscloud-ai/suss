require "pg"

module App
  def self.load_row(name)
    stage = ENV["STAGE"]
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM #{stage}_#{name} WHERE id = $1", ["1"])
  end

  def self.orders
    load_row("orders")
  end

  def self.users
    load_row("users")
  end
end
