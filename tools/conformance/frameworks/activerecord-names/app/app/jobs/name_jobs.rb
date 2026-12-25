class CreateOrderJob < ActiveJob::Base
  def perform(title)
    Order.create!(title: title)
  end
end

class ListOrdersJob < ActiveJob::Base
  def perform
    Order.all.to_a
  end
end

class CreateTicketJob < ActiveJob::Base
  def perform(code)
    Shop::Ticket.create!(code: code)
  end
end

class ListTicketsJob < ActiveJob::Base
  def perform
    Shop::Ticket.all.to_a
  end
end

class ListBasketItemsJob < ActiveJob::Base
  def perform
    Basket.first.items.to_a
  end
end
