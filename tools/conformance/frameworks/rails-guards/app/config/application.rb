require "rails"
require "action_controller/railtie"
require "guard_kit"

module GuardsApp
  class Application < Rails::Application
    config.load_defaults 8.1
    config.api_only = true
    config.eager_load = true
    config.logger = Logger.new(File::NULL)
  end
end
