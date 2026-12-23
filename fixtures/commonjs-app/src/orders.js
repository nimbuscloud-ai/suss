const { Router } = require("express");
const { chargeOrder } = require("./lib");

const router = Router();

router.post("/:id/charge", async (req, res) => {
  const charge = await chargeOrder(req.params.id);
  if (charge === null) {
    return res.status(404).json({ error: "unknown order" });
  }
  return res.status(201).json({ id: charge.id });
});

module.exports = router;
