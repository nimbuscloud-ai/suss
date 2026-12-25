require "rails"
require "action_controller/railtie"

Bundler.require(*Rails.groups)

module Shop
  class Application < Rails::Application
    config.load_defaults 8.1
    config.eager_load = true
    config.logger = Logger.new(File::NULL)
    config.action_dispatch.rescue_responses["GoneError"] = :gone
  end
end
