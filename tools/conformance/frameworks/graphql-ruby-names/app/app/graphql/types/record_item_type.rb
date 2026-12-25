module Types
  class RecordItemType < Types::BaseObject
    field :id, GraphQL::Types::ID, null: false
    field :label, String, null: false
  end
end
