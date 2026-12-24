import {
  BeforeInsert,
  Column,
  DeleteDateColumn,
  Entity,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from "typeorm";

export class AmountTooHigh extends Error {}

abstract class Slugged {
  @Column("varchar")
  title: string;

  @Column("varchar", { nullable: true })
  slug: string | null;

  @BeforeInsert()
  setSlug() {
    this.slug = this.title.toLowerCase().replaceAll(" ", "-");
  }
}

@Entity("orders")
export class Order extends Slugged {
  @PrimaryGeneratedColumn()
  id: number;
}

@Entity("refunds")
export class Refund {
  @PrimaryGeneratedColumn()
  id: number;

  @Column("integer")
  amount: number;

  @BeforeInsert()
  checkAmount() {
    if (this.amount > 100) {
      throw new AmountTooHigh();
    }
  }
}

@Entity("members")
export class Member {
  @PrimaryGeneratedColumn()
  id: number;

  @Column("varchar")
  name: string;

  @DeleteDateColumn()
  deletedAt: Date | null;
}

@Entity("baskets")
export class Basket {
  @PrimaryGeneratedColumn()
  id: number;

  @Column("varchar")
  owner: string;

  @OneToMany(
    () => BasketItem,
    (item) => item.basket,
    { cascade: true },
  )
  items: BasketItem[];
}

@Entity("basket_items")
export class BasketItem {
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

@Entity("invoices")
export class Invoice {
  @PrimaryGeneratedColumn()
  id: number;

  @Column("varchar")
  status: string;
}

@Entity("bookings")
export class Booking {
  @PrimaryGeneratedColumn()
  id: number;

  @Column("varchar")
  place: string;
}
