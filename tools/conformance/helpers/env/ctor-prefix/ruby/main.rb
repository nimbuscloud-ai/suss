class EnvConfig
  def initialize(prefix)
    @prefix = prefix
  end

  def setting(key)
    ENV["#{@prefix}#{key}"]
  end
end

module App
  CONFIG = EnvConfig.new("APP_")

  def self.region
    CONFIG.setting("REGION")
  end

  def self.bucket
    CONFIG.setting("BUCKET")
  end
end
