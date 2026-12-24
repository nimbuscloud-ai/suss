module App
  def self.setting(name)
    ENV[name]
  end

  def self.region
    setting("REGION")
  end
end
