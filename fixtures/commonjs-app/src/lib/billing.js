const axios = require("axios").default;

const config = require("../config");

async function chargeOrder(id) {
  const response = await axios.post(`/charges/${id}`, {
    key: config.readSetting("BILLING_KEY"),
  });
  return response.status === 404 ? null : response.data;
}

module.exports = { chargeOrder };
