import {
  Column,
  Entity,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from "typeorm";

@Entity("legacy_orders")
export class Order {
  @PrimaryGeneratedColumn()
  id: number;

  @Column("varchar")
  title: string;
}

// The shop DataSource puts `shop_` in front of this name.
@Entity("tickets")
export class Ticket {
  @PrimaryGeneratedColumn()
  id: number;

  @Column("varchar")
  code: string;
}

@Entity("baskets")
export class Basket {
  @PrimaryGeneratedColumn()
  id: number;

  @Column("varchar")
  owner: string;

  // Its name doesn't say which table it loads.
  @OneToMany(
    () => OrderLine,
    (line) => line.basket,
  )
  items: OrderLine[];
}

@Entity("order_lines")
export class OrderLine {
  @PrimaryGeneratedColumn()
  id: number;

  @Column("varchar")
  sku: string;

  @ManyToOne(
    () => Basket,
    (basket) => basket.items,
  )
  basket: Basket;
}
