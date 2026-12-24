module App
  def self.setting(name)
    ENV[name]
  end

  def self.nothing(name)
    nil
  end

  SOURCES = { "setting" => method(:setting), "nothing" => method(:nothing) }

  def self.region
    setting("REGION")
  end

  def self.bucket(source)
    SOURCES[source].call("BUCKET")
  end
end
