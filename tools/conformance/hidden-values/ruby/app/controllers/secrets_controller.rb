require "net/http"
require "uri"

class SecretsController < ActionController::API
  DB_PASSWORD = "EXAMPLE_MARKER_CONSTANT"
  API_TOKEN = "EXAMPLE_MARKER_LONE_CONSTANT"
  LISTED_TOKEN = "EXAMPLE_MARKER_IN_LIST"
  TEMPLATE_TOKEN = "EXAMPLE_MARKER_IN_TEMPLATE"
  JOINED_TOKEN = "EXAMPLE_MARKER_JOINED_1"
  COMPARED_TOKEN = "EXAMPLE_MARKER_COMPARED"
  SENT_TOKEN = "EXAMPLE_MARKER_SENT"
  ISSUED_TOKEN = "EXAMPLE_MARKER_ISSUED"
  ADMIN_PASSWORD = "admin"
  HOOK_TOKEN = "Readable-Path-Part-1"
  TOKENS = ["EXAMPLE_MARKER_FROM_LIST"].freeze
  SETTINGS = { password: "EXAMPLE_MARKER_FROM_OBJECT", retry: 3 }.freeze

  def hook
    render json: { ok: true }, status: :ok
  end

  def admin
    db.login(ADMIN_PASSWORD)
    render json: { role: "admin", current: ADMIN_PASSWORD }, status: :ok
  end

  def passed_on
    password = "EXAMPLE_MARKER_LOCAL"
    db.login(password)
    sign_in
    connect_with
    db.login(TOKENS[0])
    db.login(TOKENS.first)
    db.login(SETTINGS[:password])
    db.open({ ok: true, entries: [LISTED_TOKEN, "orders"] })
    db.login("v1:#{TEMPLATE_TOKEN}")
    db.login("v1:" + JOINED_TOKEN)
    db.login(Tokens.current_token)
    db.login(Tokens.api_key)
    token = "EXAMPLE_MARKER_WRITTEN_FIRST"
    token = "EXAMPLE_MARKER_WRITTEN_AGAIN" if params[:again]
    db.login(token)
    db.open({ ok: true, entries: [["api_key", "EXAMPLE_MARKER_PAIR_1"]] })
    db.basic_auth("app", "EXAMPLE_MARKER_BASIC_AUTH")
    render json: { ok: true }, status: :ok
  end

  def returned
    if request.headers["x-caller"] == COMPARED_TOKEN
      render json: { ok: true, current: SENT_TOKEN }, status: :ok
      return
    end

    render json: { ok: true, current: issued_token }, status: :ok
  end

  def create
    client_for("sk_live_EXAMPLE_MARKER_GAP").public_send(params[:way])
    db.connect(user: "app", password: "EXAMPLE_MARKER_ARG_FIELD")
    db.connect(user: "app", password: DB_PASSWORD)
    db.open({ :ok => true, :token => "EXAMPLE_MARKER_ROCKET" })
    db.open({ ok: true, token: "EXAMPLE_MARKER_LABEL" })
    db.open({ "ok" => true, "token" => "EXAMPLE_MARKER_QUOTED_KEY" })
    db.open({ ok: true, auth: { retry: 3, token: "EXAMPLE_MARKER_NESTED" } })
    db.open(
      if params[:full]
        { :ok => true, :token => "EXAMPLE_MARKER_SOURCE_ROCKET", "token" => "EXAMPLE_MARKER_SOURCE_QUOTED_KEY" }
      else
        { ok: true, token: "EXAMPLE_MARKER_SOURCE_LABEL", auth: { retry: 3, token: "EXAMPLE_MARKER_SOURCE_NESTED" } }
      end
    )
    db.login("sk_live_EXAMPLE_MARKER_PLAIN_ARG")
    db.login(API_TOKEN)

    fallback_key = ENV.fetch("API_KEY", "EXAMPLE_MARKER_ENV_DEFAULT")
    if request.headers["x-admin-token"] == "EXAMPLE_MARKER_CONDITION"
      Audit.record
      uri = URI("https://app:EXAMPLE_MARKER_URL_PASS@api.example.com/items?api_key=EXAMPLE_MARKER_URL_QUERY&page=1")
      Net::HTTP.get(uri, { "Authorization" => "Bearer EXAMPLE_MARKER_HEADER" })
      render json: {
        ok: true,
        token: "EXAMPLE_MARKER_BODY",
        fallback_key: fallback_key
      }, status: :ok
      return
    end

    render json: {
      ok: false,
      password: "Password is required"
    }, status: :unauthorized
  end

  def accounts
    Accounts.find(params[:table])
    Net::HTTP.post(URI("https://hooks.slack.com/services/T0/B0/EXAMPLE_MARKER_WEBHOOK"), "{}")
    render json: { ok: true }, status: :ok
  end

  def readable
    if params[:password].nil?
      render json: {
        password: "Password is required",
        type: "password",
        tokenType: "Bearer",
        grant_type: "refresh_token"
      }, status: :bad_request
      return
    end

    render json: {
      password: "",
      token: nil,
      secret: true,
      echoed: { password: params[:password] },
      type: "password",
      tokenType: "Bearer",
      grant_type: "refresh_token"
    }, status: :ok
  end

  private

  def sign_in(password = "EXAMPLE_MARKER_PARAMETER")
    db.login(password)
  end

  def connect_with(password: "EXAMPLE_MARKER_KEYWORD_DEFAULT")
    db.login(password)
  end

  def issued_token
    ISSUED_TOKEN
  end

  def call_hook
    Net::HTTP.post(URI("https://api.example.com/hooks/#{HOOK_TOKEN}"), "")
  end
end
