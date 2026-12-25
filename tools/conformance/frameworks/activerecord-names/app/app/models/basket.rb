class Basket < ApplicationRecord
  # Its name doesn't say which table it loads.
  has_many :items, class_name: "OrderLine"
end
