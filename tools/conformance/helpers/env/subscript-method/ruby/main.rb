class Settings
  def self.[](name)
    ENV[name]
  end

  def [](name)
    ENV["APP_#{name}"]
  end
end

module App
  def self.region
    Settings["REGION"]
  end

  def self.bucket
    settings = Settings.new
    settings["BUCKET"]
  end
end
