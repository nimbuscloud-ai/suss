module App
  def self.raw_setting(name)
    ENV[name]
  end

  def self.app_setting(key)
    raw_setting("APP_#{key}")
  end

  def self.region
    app_setting("REGION")
  end

  def self.bucket
    app_setting("BUCKET")
  end
end
