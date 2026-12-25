require "rails"
require "action_controller/railtie"

module ReceiversApp
  class Application < Rails::Application
    config.load_defaults 8.1
    config.api_only = true
    config.eager_load = true
    config.logger = Logger.new(File::NULL)
  end
end
