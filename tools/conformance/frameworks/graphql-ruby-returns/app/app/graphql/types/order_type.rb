module Types
  class OrderType < BaseObject
    field :id, ID, null: false
    field :note, String, null: true
  end
end
