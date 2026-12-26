require "pg"

module Accounts
  QUERY_TOKEN = "EXAMPLE_MARKER_IN_QUERY"

  def self.find(table)
    conn = PG.connect("dbname=app")
    conn.exec("SELECT id FROM #{table} WHERE handle = '#{QUERY_TOKEN}'")
    conn.exec("INSERT INTO accounts (email, password) VALUES ('app@example.com', 'EXAMPLE_MARKER_INSERT')")
    conn.exec("SELECT id FROM #{table} WHERE api_token = 'EXAMPLE_MARKER_QUERY'")
  end
end
