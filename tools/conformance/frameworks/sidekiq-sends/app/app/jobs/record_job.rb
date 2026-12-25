class RecordJob
  include Sidekiq::Job

  def perform(payload)
    payload
  end
end
