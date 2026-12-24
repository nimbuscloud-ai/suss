# The item is written through the association, which fills in basket_id.
class FillBasketJob < ActiveJob::Base
  def perform(sku)
    basket = Basket.create(owner: "Ada")
    basket.items << BasketItem.new(sku: sku)
  end
end
