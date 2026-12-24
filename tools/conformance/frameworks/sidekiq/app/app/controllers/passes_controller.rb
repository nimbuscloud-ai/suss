class PassesController < ApplicationController
  def enqueue_receipt
    PassReceiptJob.perform_async(params[:pass_id], params[:visitor])
    head :accepted
  end

  def enqueue_urgent
    PassReceiptJob.set(queue: "urgent").perform_async(params[:pass_id], params[:visitor])
    head :accepted
  end

  def enqueue_delayed
    ExhibitAuditJob.perform_in(60, params[:exhibit_id])
    head :accepted
  end

  def enqueue_bulk
    ExhibitAuditJob.perform_bulk([[params[:exhibit_id]]])
    head :accepted
  end

  def enqueue_archive
    ArchiveExhibitJob.perform_async(params[:exhibit_id])
    head :accepted
  end
end
