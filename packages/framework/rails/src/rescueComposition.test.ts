import { describe, expect, it } from "vitest";

import { readWrapperMetadata } from "@suss/behavioral-ir";
import { withActiveRecord } from "@suss/framework-activerecord";

import { extractRailsProject } from "./__fixtures__/railsProject.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const ROUTES = `
Rails.application.routes.draw do
  resources :accounts, only: [:show]
  resources :reports, only: [:show]
  resources :notes, only: [:show]
  resources :invoices, only: [:show]
  resources :members, only: [:show]
  namespace :api do
    resources :posts, only: [:show]
  end
end
`;

const SOURCES: Record<string, string> = {
  "app/models/application_record.rb": `
class ApplicationRecord < ActiveRecord::Base
  self.abstract_class = true
end
`,
  "app/models/account.rb": `
class Account < ApplicationRecord
end
`,
  "app/controllers/application_controller.rb": `
class ApplicationController < ActionController::Base
  before_action :load_account

  private

  def load_account
    @account = Account.find(params[:account_id])
  end
end
`,
  "app/controllers/accounts_controller.rb": `
class AccountsController < ApplicationController
  def show
    render json: @account
  end
end
`,
  "app/controllers/api/posts_controller.rb": `
module Api
  class PostsController < ApplicationController
    rescue_from ActiveRecord::RecordNotFound, with: :gone

    def show
      render json: @account
    end

    private

    def gone
      head :gone
    end
  end
end
`,
  "app/controllers/reports_controller.rb": `
class ReportsController < ApplicationController
  skip_before_action :load_account
  rescue_from(*NETWORK_ERRORS, with: :unavailable)

  def show
    render json: Account.find(params[:id])
  end

  private

  def unavailable
    head :service_unavailable
  end
end
`,
  "app/controllers/notes_controller.rb": `
class NotesController < ApplicationController
  class Missing < StandardError; end
  class BadRequest < StandardError; end

  skip_before_action :load_account
  rescue_from Missing, with: :render_error
  rescue_from StandardError, with: :oops
  rescue_from BadRequest, with: :render_error

  def show
    raise Missing if missing?
    head :ok
  end

  private

  def render_error
    head :not_found
  end

  def oops
    head :internal_server_error
  end
end
`,
  "app/controllers/invoices_controller.rb": `
class InvoicesController < ApplicationController
  class Closed < StandardError; end

  skip_before_action :load_account
  rescue_from Closed do
    respond_to do |format|
      format.json { head :gone }
    end
  end

  def show
    raise Closed if closed?
    head :ok
  end
end
`,
  "app/controllers/members_controller.rb": `
class MembersController < ApplicationController
  skip_before_action :load_account
  before_action(only: [:show]) { load_member }

  def show
    render json: @member
  end

  private

  def load_member
    @member = Account.find(params[:id])
  end
end
`,
};

/** The project's summaries, with its files read in path order, or in reverse. */
async function extract(
  order: "asListed" | "reversed",
): Promise<BehavioralSummary[]> {
  return extractRailsProject(
    { "config/routes.rb": ROUTES, ...SOURCES },
    {
      reversed: order === "reversed",
      packFrom: (rails) =>
        withActiveRecord(rails, { storageSystem: "postgresql" }),
    },
  );
}

/** Each outcome of one controller's `show` as its status or kind, beside the wrapper that added it and whether that wrapper only may catch. */
function outcomesOfShow(
  summaries: readonly BehavioralSummary[],
  controller: string,
): Array<[unknown, string | null, boolean]> {
  const show = summaries.find(
    (summary) =>
      summary.kind === "handler" &&
      summary.identity.exportPath?.join(".") === `${controller}.show`,
  );
  expect(show, controller).toBeDefined();
  return (show?.transitions ?? []).map((transition) => {
    const { output } = transition;
    const wrapper = readWrapperMetadata(transition);
    return [
      output.type === "response" && output.statusCode?.type === "literal"
        ? output.statusCode.value
        : output.type,
      wrapper?.from?.name ?? null,
      wrapper?.catchUncertain === true,
    ];
  });
}

describe("rescue_from composed onto each route", () => {
  function expectEachControllersOwnHandler(
    summaries: readonly BehavioralSummary[],
  ): void {
    expect(outcomesOfShow(summaries, "Api::PostsController")).toEqual([
      ["throw", "load_account", false],
      [200, null, false],
      [410, "gone", false],
    ]);
    expect(outcomesOfShow(summaries, "AccountsController")).toEqual([
      [404, "load_account", false],
      [200, null, false],
    ]);
  }

  it("gives an inherited filter's raise each controller's own handler, whichever controller is read first", async () => {
    expectEachControllersOwnHandler(await extract("asListed"));
    expectEachControllersOwnHandler(await extract("reversed"));
  });

  it("keeps Rails' own 404 beside a handler that only may catch the raise", async () => {
    const summaries = await extract("asListed");
    expect(outcomesOfShow(summaries, "ReportsController")).toEqual([
      [200, null, false],
      ["throw", null, false],
      [404, null, false],
      [503, "unavailable", true],
    ]);
  });

  it("adds what a rescue_from block responds with to the route that raises", async () => {
    const summaries = await extract("asListed");
    expect(outcomesOfShow(summaries, "InvoicesController")).toEqual([
      [200, null, false],
      ["throw", null, false],
      [410, "rescue_from#0", false],
    ]);
  });

  it("sends Rails' 404 for a finder in a before_action written as a block", async () => {
    const summaries = await extract("asListed");
    expect(outcomesOfShow(summaries, "MembersController")).toEqual([
      [404, "load_member", false],
      [200, null, false],
    ]);
  });

  it("tries a handler registered twice at each place it was registered", async () => {
    const summaries = await extract("asListed");
    expect(outcomesOfShow(summaries, "NotesController")).toEqual([
      [200, null, false],
      ["throw", null, false],
      [500, "oops", false],
    ]);
  });

  it("keeps the 500 when a scoped record calls a method defined via a concern class method's define_method", async () => {
    const files: Record<string, string> = {
      "config/routes.rb": `
Rails.application.routes.draw do
  resources :assets, only: [:show]
end
`,
      "app/models/application_record.rb": `
class ApplicationRecord < ActiveRecord::Base
  self.abstract_class = true
end
`,
      "app/lib/asset_errors.rb": `
module AssetErrors
  class ConnectionFailed < StandardError; end
  class BadGateway < StandardError; end
end
`,
      "app/lib/asset_fetcher.rb": `
class AssetFetcher
  def initialize(url)
    @url = url
  end

  def perform
    raise AssetErrors::ConnectionFailed if timed_out?
  end
end
`,
      "app/models/concerns/remote_asset.rb": `
module RemoteAsset
  extend ActiveSupport::Concern

  class_methods do
    def remote_attachment(attachment_name, limit, suppress_errors: true, attribute_name: nil)
      attribute_name ||= :"\#{attachment_name}_remote_url"

      define_method(:"download_\#{attachment_name}!") do |url = nil|
        url ||= self[attribute_name]
        return if url.blank?

        begin
          AssetFetcher.new(url).perform
        rescue AssetErrors::ConnectionFailed, AssetErrors::BadGateway => e
          raise e unless suppress_errors
        end
      end
    end
  end
end
`,
      "app/models/asset.rb": `
class Asset < ApplicationRecord
  include RemoteAsset

  LIMIT = 1024
  remote_attachment :payload, LIMIT, suppress_errors: false, attribute_name: :source_url

  scope :ready, -> { where.not(bucket_id: nil) }
  scope :recent, -> { order(created_at: :desc) }
end
`,
      "app/controllers/application_controller.rb": `
class ApplicationController < ActionController::Base
end
`,
      "app/controllers/assets_controller.rb": `
class AssetsController < ApplicationController
  before_action :load_asset
  rescue_from AssetErrors::ConnectionFailed, AssetErrors::BadGateway, with: :server_error

  def show
    refresh! if @asset.stale?
    head :ok
  end

  private

  def load_asset
    @asset = Asset.ready.recent.find(params[:id])
  end

  def refresh!
    @asset.download_payload!
    @asset.save!
  end

  def server_error
    head :internal_server_error
  end
end
`,
    };
    const summaries = await extractRailsProject(files, {
      packFrom: (rails) =>
        withActiveRecord(rails, { storageSystem: "postgresql" }),
    });
    const outcomes = outcomesOfShow(summaries, "AssetsController");
    // `raise e` in `download_payload!` raises one of the two classes the
    // clause lists, and the handler lists both, so it surely catches.
    expect(outcomes).toContainEqual([500, "server_error", false]);
    expect(outcomes).toContainEqual([404, "load_asset", false]);
    expect(outcomes).toContainEqual([200, null, false]);
    const refresh = summaries.find(
      (summary) =>
        summary.identity.exportPath?.join(".") === "AssetsController.refresh!",
    );
    expect(refresh?.gaps).toEqual([]);
  });

  it("composes the handler for each class a helper raises again from a rescue around a library call", async () => {
    const files: Record<string, string> = {
      "config/routes.rb": `
Rails.application.routes.draw do
  resources :files, only: [:show]
end
`,
      "app/lib/upstream.rb": `
module Upstream
  class BadResponse < StandardError; end

  CONNECTION_ERRORS = [Net::OpenTimeout, SocketError].freeze
end
`,
      "app/controllers/application_controller.rb": `
class ApplicationController < ActionController::Base
end
`,
      "app/controllers/files_controller.rb": `
class FilesController < ApplicationController
  rescue_from Upstream::BadResponse, with: :not_found
  rescue_from Net::OpenTimeout, SocketError, with: :unavailable

  def show
    fetch_file!
    head :ok
  end

  private

  def fetch_file!
    Net::HTTP.get(URI(params[:url]))
  rescue Upstream::BadResponse, *Upstream::CONNECTION_ERRORS => e
    raise e unless quiet?
  end

  def not_found
    head :not_found
  end

  def unavailable
    head :service_unavailable
  end
end
`,
    };
    const outcomes = outcomesOfShow(
      await extractRailsProject(files),
      "FilesController",
    );
    expect(outcomes).toContainEqual([404, "not_found", false]);
    expect(outcomes).toContainEqual([503, "unavailable", false]);
    expect(outcomes).toContainEqual([200, null, false]);
  });

  it("reads the ancestors of a class an action raises from a file its name doesn't lead to", async () => {
    const files: Record<string, string> = {
      "config/routes.rb": `
Rails.application.routes.draw do
  resources :notes, only: [:show]
end
`,
      "app/lib/exceptions.rb": `
module Shop
  class Error < StandardError; end
  class NotPermittedError < Error; end
end
`,
      "app/controllers/application_controller.rb": `
class ApplicationController < ActionController::Base
  rescue_from Shop::Error, with: :forbidden

  private

  def forbidden
    head :forbidden
  end
end
`,
      "app/controllers/notes_controller.rb": `
class NotesController < ApplicationController
  def show
    raise Shop::NotPermittedError unless allowed?
    head :ok
  end
end
`,
    };
    // Read without its ancestors, the class might not be under `Shop::Error`,
    // and the route would get a 403 that may happen.
    expect(
      outcomesOfShow(await extractRailsProject(files), "NotesController"),
    ).toEqual([
      [200, null, false],
      ["throw", null, false],
      [403, "forbidden", false],
    ]);
  });
});

describe("a rescue_from for a class under the one an action raises again", () => {
  const routes = `
Rails.application.routes.draw do
  resources :checks, only: [:show]
end
`;

  /** The outcomes of `show` when it rescues `rescued` and raises it again unless it renders. */
  async function raisingAgain(rescued: string): Promise<unknown[]> {
    const files: Record<string, string> = {
      "config/routes.rb": routes,
      "app/errors/gone.rb": "class Gone < StandardError; end\n",
      "app/errors/halted.rb": "class Halted < Exception; end\n",
      "app/errors/stale_record.rb":
        "class StaleRecord < ActiveRecord::RecordNotFound; end\n",
      "app/controllers/application_controller.rb": `
class ApplicationController < ActionController::Base
  rescue_from ArgumentError do
    head :bad_request
  end

  rescue_from Gone do
    head :not_found
  end

  rescue_from ActionController::ParameterMissing do
    head :unprocessable_entity
  end

  rescue_from Halted do
    head :conflict
  end

  rescue_from StaleRecord do
    head :gone
  end

  rescue_from Gatekeeper::Denied do
    head :forbidden
  end

  rescue_from ActiveRecord::SoleRecordExceeded do
    head :service_unavailable
  end
end
`,
      "app/controllers/checks_controller.rb": `
class ChecksController < ApplicationController
  def show
    run_check!
    render json: { result: "done" }
  rescue ${rescued} => e
    if e.message == "wrong user"
      render json: { result: "wrong user" }, status: :bad_request
    else
      raise e
    end
  end
end
`,
    };
    return outcomesOfShow(await extractRailsProject(files), "ChecksController");
  }

  it("may send what each handler for a class under StandardError sends, and leaves out one for a class beside it", async () => {
    const outcomes = await raisingAgain("StandardError");
    expect(outcomes).toContainEqual([200, null, false]);
    expect(outcomes).toContainEqual([400, null, false]);
    expect(outcomes).toContainEqual([400, "rescue_from#0", true]);
    expect(outcomes).toContainEqual([404, "rescue_from#1", true]);
    expect(outcomes).toContainEqual([422, "rescue_from#2", true]);
    expect(outcomes).toContainEqual([410, "rescue_from#4", true]);
    expect(outcomes).toContainEqual([403, "rescue_from#5", true]);
    expect(outcomes).toContainEqual([503, "rescue_from#6", true]);
    expect(outcomes).not.toContainEqual(
      expect.arrayContaining(["rescue_from#3"]),
    );
  });

  it("may send what a handler for an unread class of the same library sends when it raises again a class a pack lists", async () => {
    const outcomes = await raisingAgain("ActiveRecord::RecordNotFound");
    expect(outcomes).toContainEqual([503, "rescue_from#6", true]);
    expect(outcomes).toContainEqual([410, "rescue_from#4", true]);
    expect(outcomes).toContainEqual([404, null, false]);
    const handlers = outcomes.map((one) => (one as unknown[])[1]);
    expect(handlers).not.toContain("rescue_from#5");
    expect(handlers).not.toContain("rescue_from#1");
  });

  it("leaves out every handler for a gem's class when it raises again a project class", async () => {
    const outcomes = await raisingAgain("Gone");
    expect(outcomes).toContainEqual([404, "rescue_from#1", false]);
    const handlers = outcomes.map((one) => (one as unknown[])[1]);
    expect(handlers).not.toContain("rescue_from#5");
    expect(handlers).not.toContain("rescue_from#6");
  });
});

describe("a raise of ActiveRecord::Rollback", () => {
  it("reaches a handler for ActiveRecordError and leaves out one for RecordInvalid beside it", async () => {
    const files: Record<string, string> = {
      "config/routes.rb": `
Rails.application.routes.draw do
  resources :ledgers, only: [:show]
end
`,
      "app/controllers/ledgers_controller.rb": `
class LedgersController < ActionController::Base
  rescue_from ActiveRecord::RecordInvalid do
    head :unprocessable_entity
  end

  rescue_from ActiveRecord::ActiveRecordError do
    head :conflict
  end

  def show
    raise ActiveRecord::Rollback if params[:dry_run]
    render json: { result: "done" }
  end
end
`,
    };
    const outcomes = outcomesOfShow(
      await extractRailsProject(files),
      "LedgersController",
    );
    expect(outcomes).toContainEqual([409, "rescue_from#1", false]);
    expect(outcomes.map((one) => one[1])).not.toContain("rescue_from#0");
  });
});
