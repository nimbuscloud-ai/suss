module Mutations
  class CancelPass < GraphQL::Schema::RelayClassicMutation
    null true
    argument :pass_id, ID, required: true
    field :cancelled, Boolean, null: false

    def resolve(pass_id:)
      return PassRejectedError.new("Pass not found") unless Store.delete_pass(pass_id)

      { cancelled: true }
    end
  end
end
