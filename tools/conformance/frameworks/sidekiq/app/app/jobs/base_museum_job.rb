class BaseMuseumJob
  include Sidekiq::Job
  sidekiq_options queue: "archive"
end
