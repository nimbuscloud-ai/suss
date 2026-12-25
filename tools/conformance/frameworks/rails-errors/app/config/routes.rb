Rails.application.routes.draw do
  get "/raised/routing", to: "raised#routing"
  get "/raised/configured", to: "raised#configured"
  get "/raised/plain", to: "raised#plain"
  get "/raised/not-raised", to: "raised#not_raised"
  get "/raised/table", to: "raised#table"
  get "/raised/argument", to: "raised#argument"

  get "/handled/base-last", to: "handled#base_last"
  get "/handled/subclass-last", to: "handled#subclass_last"
  get "/handled/parent", to: "handled#parent"
  get "/handled/own-status", to: "handled#own_status"
  get "/handled/changed", to: "handled#changed"
  get "/handled/written-status", to: "handled#written_status"
  get "/handled/busy", to: "handled#busy"
  get "/handled/broken", to: "handled#broken"
  get "/handled/raised-again", to: "handled#raised_again"
  get "/handled/ledger", to: "handled#ledger"
  get "/handled/cause", to: "handled#cause"
  get "/handled/inherited", to: "handled#inherited"

  get "/guarded/order", to: "guarded#order"
end
