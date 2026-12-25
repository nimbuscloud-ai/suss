class OrderRecord
  attr_reader :id, :note

  def initialize(id:, note: nil)
    @id = id
    @note = note
  end
end

class RefundRecord
  attr_reader :id, :reason

  def initialize(id:, reason:)
    @id = id
    @reason = reason
  end
end

class GhostRecord
  attr_reader :id

  def initialize(id:)
    @id = id
  end
end

class UntypedRecord
  attr_reader :id

  def initialize(id:)
    @id = id
  end
end

module Store
  ORDERS = {
    "ord-1" => OrderRecord.new(id: "ord-1", note: "leave at door"),
    "ord-2" => OrderRecord.new(id: "ord-2")
  }.freeze

  SEARCH_RECORDS = {
    "ord-1" => ORDERS["ord-1"],
    "ref-1" => RefundRecord.new(id: "ref-1", reason: "damaged"),
    "ghost" => GhostRecord.new(id: "ghost"),
    "untyped" => UntypedRecord.new(id: "untyped")
  }.freeze
end
