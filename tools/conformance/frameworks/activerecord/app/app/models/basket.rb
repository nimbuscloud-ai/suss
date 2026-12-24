class Basket < ApplicationRecord
  has_many :items, class_name: "BasketItem"
end
