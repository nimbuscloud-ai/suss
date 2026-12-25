require "rails"
require "action_controller/railtie"

Bundler.require(*Rails.groups)

module Statuses
  class Application < Rails::Application
    config.load_defaults 8.1
    config.eager_load = true
    config.logger = Logger.new(File::NULL)
  end
end
