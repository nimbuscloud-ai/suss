module App
  def self.setting(name)
    ENV[name]
  end

  def self.load_setting(is_primary)
    name = "REPLICA_URL"
    name = "PRIMARY_URL" if is_primary
    setting(name)
  end
end
