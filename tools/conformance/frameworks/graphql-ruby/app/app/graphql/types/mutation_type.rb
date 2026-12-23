module Types
  class MutationType < Types::BaseObject
    field :reserve_pass, mutation: Mutations::ReservePass
    field :cancel_pass, mutation: Mutations::CancelPass
  end
end
