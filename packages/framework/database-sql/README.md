# @suss/framework-database-sql

This pack records which SQL tables a Go service reads and writes through the standard library's [database/sql](https://pkg.go.dev/database/sql).

## What this package is

A pack for the Go adapter, declared with `@suss/recognize`. It records the same `storage-access` effects the other storage packs do, so a table a Go service writes and a table another service reads are two ends of one boundary.

```go
func (s *Store) Email(ctx context.Context, id int) (string, error) {
	var email string
	err := s.db.QueryRowContext(ctx, `SELECT email FROM users WHERE id = $1`, id).Scan(&email)
	return email, err
}
```

`Email` reads `email` from `users`, picking rows by `id`.

## Which database it is

database/sql talks to a database through a driver. The pack doesn't read the driver's name from `sql.Open`, so the project says which database it is in a config file, `suss.database-sql.json`:

```json
{ "storageSystem": "postgresql" }
```

It takes `postgresql`, `mysql` or `sqlite`. The choice is the store on every access, and the dialect the statement is parsed in.

## What it reads

| Receiver | Statement first | Context, then statement |
| --- | --- | --- |
| `*sql.DB`, `*sql.Tx`, `*sql.Conn` | `Query`, `QueryRow`, `Exec`, `Prepare` | `QueryContext`, `QueryRowContext`, `ExecContext`, `PrepareContext` |

A receiver counts when it is declared as one of those types, or when it comes from the call that makes one: `sql.Open`, `sql.OpenDB`, `db.Begin`, `db.BeginTx`, `db.Conn` or `conn.BeginTx`.

A `*sql.Stmt` takes no statement of its own. The pack reads the one its `Prepare` was given, so both calls below are recorded, one for preparing the statement and one for running it:

```go
stmt, err := tx.PrepareContext(ctx, `INSERT INTO users (email) VALUES ($1)`)
_, err = stmt.ExecContext(ctx, email)
```

The statement goes to `@suss/sql`, which works out the tables it touches, the columns it lists, and what it selects rows by. A statement kept in a constant, built with `fmt.Sprintf` or joined with `+` is read the same as one written in the call. A value the evaluator can't settle becomes a parameter. A table it can't settle gets a hole, so `"SELECT id FROM archive_" + table` is a read of `archive_{table}`.

## Where it stops

- **A statement the pack can't read.** When the whole text is a parameter, the pack records nothing. `BEGIN`, `SET` and anything else that touches no table give nothing either.
- **A schema change.** `CREATE TABLE` and `ALTER TABLE` read and write no rows, so a migration gives nothing unless it also inserts, updates or deletes.
- **A name written more than once.** After `if active { query += " WHERE .." }`, or when one `query` variable is reused for a second statement, the pack reads neither version.
- **A statement the SQL grammar rejects.** Some SQLite upserts and some long migrations can't be parsed, and they give nothing.
- **A statement prepared in another function.** A `*sql.Stmt` that arrives as a parameter or was stored in a struct field gives nothing where it runs. The `Prepare` is still recorded.
- **A list of columns kept in a constant.** `"SELECT " + columns + " FROM users"` gives the table and leaves the columns out.
- **A struct that embeds `*sql.DB`.** A call on the promoted method, `store.Query(..)`, is not read, and `store.DB.Query(..)` is.
- **sqlx, pgx's own API and gorm.** They are other libraries with methods of their own.

Every access reports its scope as `default`. A service with two databases can't yet tell which one a call reached.

## Where it fits in suss

The pack depends on `@suss/recognize`, where its calls are declared with `sqlStatements`, on `@suss/extractor` for the storage option, and on `@suss/adapter-go` for the `GoPack` type. The storage pass in `@suss/checker` pairs what this pack records with whatever declares the database.

- [Documentation](https://nimbuscloud-ai.github.io/suss/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

## License

Apache-2.0
