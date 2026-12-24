ActiveRecord::Schema.define(version: 1) do
  create_table "orders" do |t|
    t.string "title"
    t.string "slug"
    t.string "status"
  end

  create_table "refunds" do |t|
    t.integer "amount"
  end

  create_table "members" do |t|
    t.string "name"
    t.datetime "deleted_at"
  end

  create_table "baskets" do |t|
    t.string "owner"
  end

  create_table "basket_items" do |t|
    t.integer "basket_id"
    t.string "sku"
  end

  create_table "invoices" do |t|
    t.string "status"
  end

  create_table "bookings" do |t|
    t.string "place"
  end

  create_table "parcels" do |t|
    t.string "address"
  end
end
