class EnvConfig
  def setting(name)
    ENV[name]
  end
end

module App
  CONFIG = EnvConfig.new

  def self.region
    CONFIG.setting("REGION")
  end

  def self.bucket
    CONFIG.setting("BUCKET")
  end
end
