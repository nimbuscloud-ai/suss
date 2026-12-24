class PassReceiptJob
  include Sidekiq::Job
  sidekiq_options queue: "mailers"

  def perform(pass_id, visitor)
    { pass_id: pass_id, visitor: visitor }
  end
end
