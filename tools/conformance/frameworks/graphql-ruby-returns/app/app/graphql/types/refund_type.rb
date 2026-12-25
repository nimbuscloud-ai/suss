module Types
  class RefundType < BaseObject
    field :id, ID, null: false
    field :reason, String, null: false
  end
end
