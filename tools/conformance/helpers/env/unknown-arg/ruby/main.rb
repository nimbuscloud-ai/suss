module App
  def self.setting(name)
    ENV[name]
  end

  def self.region
    setting("REGION")
  end

  def self.dynamic_setting(name)
    setting(name)
  end
end
