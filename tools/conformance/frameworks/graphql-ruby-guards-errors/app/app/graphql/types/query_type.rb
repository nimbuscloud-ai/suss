module Types
  class QueryType < BaseObject
    field :secret_note, resolver: Resolvers::SecretNoteResolver
    field :public_note, String, null: false
    field :admin_report, Types::AdminReportType, null: true
    field :account, String, null: true, extensions: [Extensions::SignedInExtension]

    field :order, Types::OrderType, null: true do
      argument :id, ID, required: true
    end

    field :shop_name, String, null: false

    field :check_coupon, String, null: true do
      argument :code, String, required: true
    end

    def public_note
      "open"
    end

    def admin_report
      { audit_log: "ok", pending_count: 3 }
    end

    def account
      "account:#{context[:user]}"
    end

    def order(id:)
      { id: id }
    end

    def shop_name
      "Shop"
    end

    def check_coupon(code:)
      return GraphQL::ExecutionError.new("Invalid coupon") unless code == "SAVE10"

      "10% off"
    end
  end
end
