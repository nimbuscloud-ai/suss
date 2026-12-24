module Store
  EXHIBITS = [
    { id: "ex-1", title: "Bronze Mask", wing: "west", curator_id: "cur-1", closed: false },
    { id: "ex-2", title: "Glass Bowl", wing: "east", curator_id: nil, closed: false },
    { id: "ex-closed", title: "Sun Dial", wing: "west", curator_id: "cur-1", closed: true }
  ].freeze

  CURATORS = {
    "cur-1" => { id: "cur-1", name: "Ada Vance" }
  }.freeze

  NOTES = {
    "ex-1" => "Handle with gloves"
  }.freeze

  @passes = { "pass-1" => { id: "pass-1", exhibit_id: "ex-1", visitor: "Sam" } }
  @next_pass = 2

  def self.list_exhibits(wing)
    wing.nil? ? EXHIBITS : EXHIBITS.select { |exhibit| exhibit[:wing] == wing }
  end

  def self.find_exhibit(id)
    EXHIBITS.find { |exhibit| exhibit[:id] == id }
  end

  def self.find_curator(id)
    CURATORS[id]
  end

  def self.read_note(exhibit_id)
    NOTES[exhibit_id]
  end

  def self.pass_count(exhibit_id)
    @passes.values.count { |pass| pass[:exhibit_id] == exhibit_id }
  end

  def self.create_pass(exhibit_id, visitor)
    duplicate = @passes.values.any? { |pass| pass[:exhibit_id] == exhibit_id && pass[:visitor] == visitor }
    raise GraphQL::ExecutionError, "Pass already reserved" if duplicate

    id = "pass-#{@next_pass}"
    @next_pass += 1
    record = { id: id, exhibit_id: exhibit_id, visitor: visitor }
    @passes[id] = record
    record
  end

  def self.delete_pass(pass_id)
    !@passes.delete(pass_id).nil?
  end
end
