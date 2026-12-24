module App
  def self.setting(options)
    ENV[options[:name]]
  end

  def self.region
    setting({ name: "REGION" })
  end

  def self.bucket
    setting({ name: "BUCKET" })
  end
end
