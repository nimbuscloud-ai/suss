require_relative "../lib/ticket_routes"
require_relative "health_routes"

Rails.application.routes.draw do
  draw(:rooms)

  scope "/reports" do
    Dir[Rails.root.join("config/reports/*.rb")].each do |file|
      instance_eval(File.read(file))
    end
  end

  scope "/exports" do
    TicketRoutes::FORMATS.each do |format|
      get "/#{format}", to: "museum#export", defaults: { kind: format }
    end
  end

  scope "/tickets" do
    TicketRoutes.add(self)
  end
end
