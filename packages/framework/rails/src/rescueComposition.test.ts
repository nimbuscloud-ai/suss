import { describe, expect, it } from "vitest";

import { readWrapperMetadata } from "@suss/behavioral-ir";
import { withActiveRecord } from "@suss/framework-activerecord";

import { extractRailsProject } from "./__fixtures__/railsProject.js";

import type { BehavioralSummary, Predicate } from "@suss/behavioral-ir";

const ROUTES = `
Rails.application.routes.draw do
  resources :accounts, only: [:show]
  resources :reports, only: [:show]
  resources :notes, only: [:show]
  resources :invoices, only: [:show]
  resources :members, only: [:show]
  resources :gateways, only: [:show]
  resources :ledgers, only: [:show]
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
  "app/models/gateway.rb": `
module Gateway
  class Down < StandardError; end
  class Slow < StandardError; end
  class Closed < StandardError; end

  ERRORS = [Down, Slow].freeze
end
`,
  "app/controllers/gateways_controller.rb": `
class GatewaysController < ApplicationController
  skip_before_action :load_account
  rescue_from(*Gateway::ERRORS, with: :unavailable)

  def show
    raise Gateway::Down if down?
    head :ok
  end

  private

  def unavailable
    head :service_unavailable
  end
end
`,
  "app/controllers/ledgers_controller.rb": `
class LedgersController < ApplicationController
  skip_before_action :load_account
  rescue_from(*Gateway::ERRORS, with: :unavailable)

  def show
    raise Gateway::Closed if closed?
    head :ok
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

/** The conditions on each outcome of one controller's `show`, as they're written. */
function conditionsOfShow(
  summaries: readonly BehavioralSummary[],
  controller: string,
): string[][] {
  const show = summaries.find(
    (summary) =>
      summary.kind === "handler" &&
      summary.identity.exportPath?.join(".") === `${controller}.show`,
  );
  return (show?.transitions ?? []).map((transition) =>
    transition.conditions.map(conditionText),
  );
}

function conditionText(condition: Predicate): string {
  if (condition.type === "negation") {
    return `!${conditionText(condition.operand)}`;
  }

  return "sourceText" in condition && typeof condition.sourceText === "string"
    ? condition.sourceText
    : condition.type;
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

  it("matches a rescue_from splatted constant to the classes in its array", async () => {
    const summaries = await extract("asListed");
    expect(outcomesOfShow(summaries, "GatewaysController")).toEqual([
      [200, null, false],
      ["throw", null, false],
      [503, "unavailable", false],
    ]);
    expect(outcomesOfShow(summaries, "LedgersController")).toEqual([
      [200, null, false],
      ["throw", null, false],
    ]);
  });

  it("matches a rescue_from splat of concatenated constant arrays", async () => {
    const files: Record<string, string> = {
      "config/routes.rb": `
Rails.application.routes.draw do
  resources :parcels, only: [:show]
  resources :depots, only: [:show]
end
`,
      "app/models/upstream.rb": `
module Upstream
  class Timeout < StandardError; end
  class Reset < StandardError; end
  class Other < StandardError; end

  CLIENT_ERRORS = [Timeout].freeze
  SERVER_ERRORS = [Reset].freeze
  ALL_ERRORS = (CLIENT_ERRORS + SERVER_ERRORS).freeze
end
`,
      "app/controllers/parcels_controller.rb": `
class ParcelsController < ActionController::Base
  rescue_from(*Upstream::ALL_ERRORS, with: :unavailable)

  def show
    raise Upstream::Reset if down?
    head :ok
  end

  private

  def unavailable
    head :service_unavailable
  end
end
`,
      "app/controllers/depots_controller.rb": `
class DepotsController < ActionController::Base
  rescue_from(*Upstream::ALL_ERRORS, with: :unavailable)

  def show
    raise Upstream::Other if down?
    head :ok
  end

  private

  def unavailable
    head :service_unavailable
  end
end
`,
    };
    const summaries = await extractRailsProject(files);
    expect(outcomesOfShow(summaries, "ParcelsController")).toEqual([
      [200, null, false],
      ["throw", null, false],
      [503, "unavailable", false],
    ]);
    expect(outcomesOfShow(summaries, "DepotsController")).toEqual([
      [200, null, false],
      ["throw", null, false],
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

  /** The outcomes of `show`, with ActiveRecord's pack in the run, when it runs `body`. */
  async function inLedger(body: string, helpers = ""): Promise<unknown[]> {
    return outcomesOfShow(
      await ledgerSummaries(body, helpers),
      "LedgersController",
    );
  }

  /** The ledger app's summaries, with ActiveRecord locked at `lockedAt` and its one `rescue_from` for `rescued`. */
  async function ledgerSummaries(
    body: string,
    helpers: string,
    {
      lockedAt,
      rescued = "ActiveRecord::ActiveRecordError",
    }: { lockedAt?: string; rescued?: string } = {},
  ): Promise<BehavioralSummary[]> {
    const lock =
      lockedAt === undefined
        ? {}
        : { "Gemfile.lock": gemfileLockWith(lockedAt) };
    const files: Record<string, string> = {
      ...lock,
      "config/routes.rb": `
Rails.application.routes.draw do
  resources :ledgers, only: [:show]
end
`,
      "app/models/application_record.rb": `
class ApplicationRecord < ActiveRecord::Base
  self.abstract_class = true
end
`,
      "app/models/ledger.rb": `
class Ledger < ApplicationRecord
end
`,
      "app/controllers/ledgers_controller.rb": `
class LedgersController < ActionController::Base
  rescue_from ${rescued} do
    head :conflict
  end

  def show
${body}
    render json: { result: "done" }
  end

  private

  def settle
    raise ActiveRecord::Rollback if params[:dry_run]
  end
${helpers}
end
`,
    };
    return extractRailsProject(files, {
      packFrom: (rails) =>
        withActiveRecord(rails, { storageSystem: "postgresql" }),
    });
  }

  // The path from the raise and the one past it join after the transaction, as they do after a rescue.
  it("stops at the transaction whose block raises it, and renders after it either way", async () => {
    const summaries = await ledgerSummaries(
      `    Ledger.transaction do
      raise ActiveRecord::Rollback if params[:dry_run]
    end`,
      "",
    );
    expect(outcomesOfShow(summaries, "LedgersController")).toEqual([
      [200, null, false],
      [200, null, false],
    ]);
    expect(conditionsOfShow(summaries, "LedgersController")).toEqual([
      [],
      ["catch"],
    ]);
  });

  it("carries the test the raise was under past the transaction, so a later test of it isn't read both ways", async () => {
    const summaries = await ledgerSummaries(
      `    ok = params[:ok]
    Ledger.transaction do
      raise ActiveRecord::Rollback unless ok
      Ledger.first
    end
    return head(:conflict) unless ok`,
      "",
    );
    expect(conditionsOfShow(summaries, "LedgersController")).toEqual([
      ["!truthinessCheck"],
      ["catch", "!truthinessCheck"],
      ["truthinessCheck"],
      ["catch", "truthinessCheck"],
    ]);
  });

  it("doesn't walk what the transaction stops into a rescue around it", async () => {
    const summaries = await ledgerSummaries(
      `    begin
      Ledger.transaction do
        raise ActiveRecord::Rollback if params[:dry_run]
      end
    rescue StandardError
      head :internal_server_error
      return
    end`,
      "",
    );
    expect(outcomesOfShow(summaries, "LedgersController")).toEqual([
      [500, null, false],
      [200, null, false],
      [200, null, false],
    ]);
    expect(conditionsOfShow(summaries, "LedgersController")).toEqual([
      ["catch"],
      [],
      ["catch"],
    ]);
  });

  it("stops at the transaction whose block calls the method that raises it, with one path after it", async () => {
    const summaries = await ledgerSummaries(
      `    Ledger.transaction do
      settle
    end`,
      "",
    );
    expect(outcomesOfShow(summaries, "LedgersController")).toEqual([
      [200, null, false],
    ]);
    expect(conditionsOfShow(summaries, "LedgersController")).toEqual([[]]);
  });

  it("stops at a record's with_lock, which runs its block in a transaction", async () => {
    const outcomes = await inLedger(`    Ledger.new.with_lock do
      settle
    end`);
    expect(outcomes).toEqual([[200, null, false]]);
  });

  it("still reaches the handler from a call outside the transaction", async () => {
    const outcomes = await inLedger(`    Ledger.transaction do
      Ledger.first
    end
    settle`);
    expect(outcomes).toContainEqual([409, "rescue_from#0", false]);
  });

  it("still reaches the handler from a class the transaction doesn't rescue, with no catch path after it", async () => {
    const summaries = await ledgerSummaries(
      `    Ledger.transaction do
      raise ActiveRecord::RecordNotFound if params[:missing]
    end`,
      "",
    );
    const outcomes = outcomesOfShow(summaries, "LedgersController");
    expect(outcomes).toContainEqual([409, "rescue_from#0", false]);
    expect(outcomes).toContainEqual([200, null, false]);
    expect(conditionsOfShow(summaries, "LedgersController")).not.toContainEqual(
      ["catch"],
    );
  });

  describe("through a helper of the controller that runs its block in a transaction", () => {
    const atomically = `
  def atomically
    Ledger.transaction { yield }
  end
`;

    it("stops what a method the block calls raises", async () => {
      const summaries = await ledgerSummaries(
        `    atomically do
      settle
    end`,
        atomically,
      );
      expect(outcomesOfShow(summaries, "LedgersController")).toEqual([
        [200, null, false],
      ]);
      expect(conditionsOfShow(summaries, "LedgersController")).toEqual([[]]);
    });

    // A helper may run its block more than once, so the block stays a loop inside the try, and the raise's path keeps the loop's test.
    it("stops what the block raises, and renders after it either way", async () => {
      const summaries = await ledgerSummaries(
        `    atomically do
      raise ActiveRecord::Rollback if params[:dry_run]
    end`,
        atomically,
      );
      expect(conditionsOfShow(summaries, "LedgersController")).toEqual([
        ["!loop exited via throw: atomically"],
        ["catch"],
        ["some iteration of: atomically", "truthinessCheck"],
      ]);
      expect(outcomesOfShow(summaries, "LedgersController")).toEqual([
        [200, null, false],
        [200, null, false],
        [200, null, false],
      ]);
    });
  });

  it.each([
    "Ledger.create_or_find_by(name: params[:name])",
    "Ledger.create_or_find_by!(name: params[:name])",
    "Ledger.new.with_transaction_returning_status",
  ])("stops at %s, which runs its block in a transaction", async (call) => {
    const outcomes = await inLedger(`    ${call} do
      raise ActiveRecord::Rollback if params[:dry_run]
    end`);
    expect(outcomes).toEqual([
      [200, null, false],
      [200, null, false],
    ]);
  });

  // The handler here is for Rollback alone, so a 409 means the Rollback got out.
  describe("in a find_or_create_by block, which runs in a transaction from ActiveRecord 7.2", () => {
    const rescued = "ActiveRecord::Rollback";
    const findOrCreate = (
      bang: "" | "!",
    ) => `    Ledger.find_or_create_by${bang}(name: params[:name]) do
      raise ActiveRecord::Rollback if params[:dry_run]
    end`;
    const statusesWith = async (bang: "" | "!", lockedAt: string) =>
      outcomesOfShow(
        await ledgerSummaries(findOrCreate(bang), "", { lockedAt, rescued }),
        "LedgersController",
      ).map(([status]) => status);

    it.each(["", "!"] as const)(
      "reaches the handler with ActiveRecord locked at 6.1, where the block runs before the transaction (find_or_create_by%s)",
      async (bang) => {
        expect(await statusesWith(bang, "6.1.7.10")).toContain(409);
      },
    );

    it.each(["", "!"] as const)(
      "stops there with ActiveRecord locked at 7.2 (find_or_create_by%s)",
      async (bang) => {
        expect(await statusesWith(bang, "7.2.3.1")).not.toContain(409);
      },
    );

    it.each(["", "!"] as const)(
      "may stop there without a Gemfile.lock, and says why on the handler's outcome (find_or_create_by%s)",
      async (bang) => {
        const summaries = await ledgerSummaries(findOrCreate(bang), "", {
          rescued,
        });
        expect(outcomesOfShow(summaries, "LedgersController")).toContainEqual([
          409,
          "rescue_from#0",
          true,
        ]);
        expect(reasonsOfShow(summaries)).toContainEqual([
          409,
          `suss couldn't read which version of activerecord the project locks, and only 7.2 and later stop ActiveRecord::Rollback raised in the block of find_or_create_by${bang}`,
        ]);
      },
    );

    // A helper's raises are worked out without the path they took, so the reason stops at the helper for now.
    it("leaves the reason out when the block is in a helper the route calls", async () => {
      const summaries = await ledgerSummaries(
        "    ensure_ledger",
        `
  def ensure_ledger
${findOrCreate("")}
  end
`,
        { rescued },
      );
      expect(outcomesOfShow(summaries, "LedgersController")).toContainEqual([
        409,
        "rescue_from#0",
        true,
      ]);
      expect(
        reasonsOfShow(summaries).filter(([status]) => status === 409),
      ).toEqual([[409, null]]);
    });

    // The paths through the block, the raise's included, join the one where it didn't run after the call.
    it("renders once after the call, with the calls in the block under the test of whether it ran", async () => {
      const summaries = await ledgerSummaries(
        `    Ledger.find_or_create_by(name: params[:name]) do
      Ledger.create(name: "opening")
      raise ActiveRecord::Rollback if params[:dry_run]
    end`,
        "",
        { lockedAt: "7.2.3.1", rescued },
      );
      const ran =
        "Ledger.find_or_create_by(name: params[:name]) runs its block";
      expect(conditionsOfShow(summaries, "LedgersController")).toEqual([
        [],
        [ran, "catch"],
      ]);
      expect(outcomesOfShow(summaries, "LedgersController")).toEqual([
        [200, null, false],
        [200, null, false],
      ]);
      expect(callsOfShow(summaries)[0]).toEqual([
        ["Ledger.find_or_create_by", []],
        ["Ledger.create", [ran]],
      ]);
    });
  });
});

/** The calls each outcome of LedgersController's `show` makes, in order, each beside the tests it runs under. */
function callsOfShow(
  summaries: readonly BehavioralSummary[],
): Array<Array<[string, string[]]>> {
  const show = summaries.find(
    (summary) =>
      summary.kind === "handler" &&
      summary.identity.exportPath?.join(".") === "LedgersController.show",
  );
  return (show?.transitions ?? []).map((transition) =>
    transition.effects.flatMap(
      (effect): Array<[string, string[]]> =>
        effect.type === "invocation"
          ? [[effect.callee, (effect.preconditions ?? []).map(conditionText)]]
          : [],
    ),
  );
}

/** Each outcome of LedgersController's `show` as its status, beside the reason it's low confidence, if it is. */
function reasonsOfShow(
  summaries: readonly BehavioralSummary[],
): Array<[unknown, string | null]> {
  const show = summaries.find(
    (summary) =>
      summary.kind === "handler" &&
      summary.identity.exportPath?.join(".") === "LedgersController.show",
  );
  return (show?.transitions ?? []).map((transition) => [
    transition.output.type === "response" &&
    transition.output.statusCode?.type === "literal"
      ? transition.output.statusCode.value
      : transition.output.type,
    transition.confidence?.level === "low"
      ? (transition.confidence.reason ?? null)
      : null,
  ]);
}

/** A Gemfile.lock that locks ActiveRecord at this version. */
function gemfileLockWith(activeRecord: string): string {
  return [
    "GEM",
    "  remote: https://rubygems.org/",
    "  specs:",
    `    activerecord (${activeRecord})`,
    `      activesupport (= ${activeRecord})`,
    `    activesupport (${activeRecord})`,
    "",
    "DEPENDENCIES",
    "  activerecord",
    "",
  ].join("\n");
}
