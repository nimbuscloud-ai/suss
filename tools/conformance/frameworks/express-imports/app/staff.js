function requireStaff(req, res, next) {
  if (!req.get("authorization")) {
    return res.status(401).json({ error: "Staff only" });
  }

  next();
}

module.exports = { requireStaff };
