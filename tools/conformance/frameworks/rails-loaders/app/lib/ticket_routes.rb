module TicketRoutes
  FORMATS = %w[csv pdf].freeze

  def self.add(router)
    router.get "/price", to: "museum#ticket_price"
  end
end
