module Types
  class BaseObject < GraphQL::Schema::Object
    # Defines the singular and plural query fields for one entity name.
    def self.crud(name, rows)
      singular = name.to_sym
      plural = :"#{name}s"

      field singular, Types::RecordItemType, null: true do
        argument :id, GraphQL::Types::ID, required: true
      end
      define_method(singular) do |id:|
        rows.find { |row| row[:id] == id }
      end

      field plural, [Types::RecordItemType], null: false
      define_method(plural) do
        rows
      end
    end
  end
end
