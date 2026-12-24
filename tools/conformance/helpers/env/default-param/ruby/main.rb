module App
  def self.setting(name = "REGION")
    ENV[name]
  end

  def self.default_region
    setting
  end

  def self.bucket
    setting("BUCKET")
  end
end
