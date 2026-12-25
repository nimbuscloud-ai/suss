Rails.application.routes.draw do
  get "/cleanup-returns/override", to: "ways_out#cleanup_override"
  get "/cleanup-returns/log-only", to: "ways_out#cleanup_log_only"
  get "/error-becomes-another/rethrow", to: "ways_out#error_rethrow"
  get "/error-becomes-another/cause", to: "ways_out#error_cause"
  get "/loop-without-an-end/run", to: "ways_out#loop_run"
  get "/loop-without-an-end/stop-iteration", to: "ways_out#loop_stop_iteration"
  get "/continue-in-a-catch/retry", to: "ways_out#continue_retry"
  get "/process-ends-in-a-try/before", to: "ways_out#process_ends_before"
end
