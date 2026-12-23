module Types
  class PassType < Types::BaseObject
    field :id, ID, null: false
    field :exhibit_id, ID, null: false
    field :visitor, String, null: false
  end
end
