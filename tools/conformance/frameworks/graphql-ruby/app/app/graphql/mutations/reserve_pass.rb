module Mutations
  class ReservePass < Mutations::BaseMutation
    null false
    argument :exhibit_id, ID, required: true
    argument :visitor, String, required: true
    field :pass, Types::PassType, null: false

    def authorized?(**_args)
      return false unless context[:staff_token] == "curator-secret"

      true
    end

    def resolve(exhibit_id:, visitor:)
      raise GraphQL::ExecutionError, "Visitor is required" if visitor.strip.empty?

      { pass: Store.create_pass(exhibit_id, visitor) }
    end
  end
end
