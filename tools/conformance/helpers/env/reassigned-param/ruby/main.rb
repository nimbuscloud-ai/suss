module App
  def self.setting(name)
    name = "APP_#{name}"
    ENV[name]
  end

  def self.region
    setting("REGION")
  end

  def self.bucket
    setting("BUCKET")
  end
end
