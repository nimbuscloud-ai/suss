Rails.application.routes.draw do
  post "/passes/receipt", to: "passes#enqueue_receipt"
  post "/passes/urgent", to: "passes#enqueue_urgent"
  post "/passes/delayed", to: "passes#enqueue_delayed"
  post "/passes/bulk", to: "passes#enqueue_bulk"
  post "/exhibits/archive", to: "passes#enqueue_archive"
end
