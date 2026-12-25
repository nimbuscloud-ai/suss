module Types
  module BillingFields
    def self.included(base)
      base.field :invoice, String, null: true do
        argument :id, GraphQL::Types::ID, required: true
      end
    end

    def invoice(id:)
      "invoice:#{id}"
    end
  end
end
