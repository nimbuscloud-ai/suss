module App
  def self.region(given = nil)
    name = "REGION"
    if given
      name = given
    end
    ENV[name]
  end
end
