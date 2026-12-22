// A Lambda handler, and beside it a function nothing here calls.

const axios = require("axios");

exports.handler = async (event) => {
  await axios.post("/events", { id: event.id });
  return { statusCode: 202 };
};

module.exports.replay = async (id) => axios.get(`/events/${id}`);
