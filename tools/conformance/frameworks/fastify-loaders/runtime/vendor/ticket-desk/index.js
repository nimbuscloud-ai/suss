export default async function ticketDesk(app) {
  app.get("/price", async () => ({ price: 9 }));
}
