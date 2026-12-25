/**
 * rubyPrograms.ts: the small Rails projects that random edits are made to.
 *
 * Each has methods, classes and constants that nothing uses at first,
 * since the first use of something is the edit a cached run missed before.
 */

import { netHttpClient } from "@suss/client-net-http";
import { activeRecordFramework } from "@suss/framework-activerecord";
import { railsFramework } from "@suss/framework-rails";

import { RUBY_EDITS } from "./indentedParts.js";
import { rubyReads } from "./projectReads.js";

import type { EditProgram } from "./editPrograms.js";
import type { Files } from "./statementEdits.js";

const GEMFILE = `source "https://rubygems.org"
gem "rails"
`;

const APPLICATION = `class ApplicationController < ActionController::API
end
`;

const PASSED_VALUES: Files = {
  Gemfile: GEMFILE,
  "config/routes.rb": `Rails.application.routes.draw do
  get "/orders", to: "orders#index"
  patch "/orders/:id", to: "orders#update"
  resources :carts, only: [:show]
end
`,
  "app/controllers/application_controller.rb": APPLICATION,
  "app/controllers/orders_controller.rb": `class OrdersController < ApplicationController
  def index
    render(json: Calls.by_name)
  end

  def update
    return head(:not_found) if params[:id] == ""

    Calls.change("/orders")
    render(json: { id: params[:id] }, status: 202)
  end
end
`,
  "app/controllers/carts_controller.rb": `class CartsController < ApplicationController
  def show
    render(json: Loads.load)
  end
end
`,
  "app/lib/names.rb": `module Names
  ORDER = "order"
  CART = "cart"
  SPARE = "spare"
end
`,
  "app/lib/loads.rb": `module Loads
  BASE = "https://api.test"

  def self.load(key = "id", base: BASE)
    Net::HTTP.get(URI("#{base}/#{key}"))
  end

  def self.send_to(path, body)
    Net::HTTP.post(URI(BASE + path), body)
  end

  def self.unused(key)
    load(key)
  end
end
`,
  "app/lib/calls.rb": `module Calls
  Remote = Loads

  def self.by_name
    Loads.load(Names::ORDER)
  end

  def self.change(path)
    raise ArgumentError if path == ""

    Remote.send_to(path, "body")
  end

  def self.spare
    Remote.load("spare", base: "https://spare.test")
  end
end
`,
};

const CLASSES: Files = {
  Gemfile: GEMFILE,
  "config/routes.rb": `Rails.application.routes.draw do
  resources :items, only: [:index, :show, :destroy]
end
`,
  "db/schema.rb": `ActiveRecord::Schema[7.1].define do
  create_table "items" do |t|
    t.string "name"
  end
end
`,
  "app/controllers/application_controller.rb": APPLICATION,
  "app/controllers/concerns/signed_in.rb": `module SignedIn
  def require_user
    head(:unauthorized) if request.headers["X-User"].nil?
  end

  def require_owner
    head(:forbidden)
  end
end
`,
  "app/controllers/items_controller.rb": `class ItemsController < ApplicationController
  include SignedIn
  before_action :require_user, only: [:destroy]

  def index
    render(json: Item.recent)
  end

  def show
    render(json: Bikes.call(params[:id]))
  end

  def destroy
    Item.find(params[:id]).destroy!
    head(:no_content)
  end
end
`,
  "app/models/item.rb": `class Item < ActiveRecord::Base
  def self.recent
    order(:name).limit(10)
  end

  def self.spare
    where(name: "spare")
  end
end
`,
  "app/services/depot.rb": `class Depot
  def self.call(key)
    new(key).call
  end

  def initialize(key)
    @key = key
  end

  def call
    raise ArgumentError if @key.nil?

    load(@key)
  end

  def base
    "https://depot.test"
  end

  def load(key)
    Net::HTTP.get(URI("#{base}/#{key}"))
  end
end
`,
  "app/services/bikes.rb": `class Bikes < Depot
  def base
    "https://bikes.test"
  end
end
`,
  "app/services/spare.rb": `class Spare < Depot
  def load(key)
    Item.spare
  end
end
`,
};

export const RUBY_PROGRAMS: readonly EditProgram[] = [
  { name: "ruby passed values", files: PASSED_VALUES },
  { name: "ruby classes", files: CLASSES },
].map((program) => ({
  ...program,
  language: RUBY_EDITS,
  open: rubyReads(() => [
    railsFramework(),
    activeRecordFramework({ storageSystem: "postgresql" }),
    netHttpClient(),
  ]),
}));
