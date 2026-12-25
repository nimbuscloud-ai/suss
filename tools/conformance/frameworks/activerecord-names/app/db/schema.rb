ActiveRecord::Schema.define(version: 1) do
  create_table "legacy_orders" do |t|
    t.string "title"
  end

  create_table "shop_tickets" do |t|
    t.string "code"
  end

  create_table "baskets" do |t|
    t.string "owner"
  end

  create_table "order_lines" do |t|
    t.integer "basket_id"
    t.string "sku"
  end
end
