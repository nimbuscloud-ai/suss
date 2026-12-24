# save doesn't say which column it writes. The line before it does.
class PayInvoiceJob < ActiveJob::Base
  def perform
    invoice = Invoice.first
    invoice.status = "paid"
    invoice.save
  end
end
