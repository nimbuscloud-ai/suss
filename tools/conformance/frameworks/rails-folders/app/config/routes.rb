Dir[Rails.root.join("config/piers/*.rb")].sort.each { |file| load file }

Rails.application.routes.draw do
  get "/health", to: "harbor#show"

  Dir.children(Rails.root.join("config/routes")).sort.each do |name|
    next if name.start_with?("_")

    draw(File.basename(name, ".rb"))
  end

  %w[north south].each do |side|
    scope "/#{side}" do
      Dir.glob(Rails.root.join("config/docks", side, "*.rb")) do |file|
        instance_eval(File.read(file), file)
      end
    end
  end

  scope "/berths" do
    Dir[File.join(ENV.fetch("BERTHS"), "*.rb")].each do |file|
      instance_eval(File.read(file), file)
    end
  end
end
