module Types
  class AdminReportType < BaseObject
    field :audit_log, String, null: false
    field :pending_count, Integer, null: false

    def self.authorized?(object, context)
      return false unless context[:user]

      super
    end

    def audit_log
      object[:audit_log]
    end

    def pending_count
      object[:pending_count]
    end
  end
end
