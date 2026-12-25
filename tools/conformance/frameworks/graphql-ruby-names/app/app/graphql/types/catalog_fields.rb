module Types
  module CatalogFields
    def self.included(base)
      base.field :catalog, [String], null: false
    end

    def catalog
      ["tea", "coffee"]
    end
  end
end
