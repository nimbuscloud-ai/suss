module Lockers
  class Missing < StandardError; end

  class Stuck < StandardError; end

  LOCKERS = { "a" => "free", "b" => "stuck" }.freeze

  def self.find(id)
    raise Missing unless LOCKERS.key?(id)

    LOCKERS[id]
  end

  def self.take(id)
    state = find(id)
    raise Stuck if state == "stuck"

    state
  end

  def self.find_or_nil(id)
    find(id)
  rescue Missing
    nil
  end
end
