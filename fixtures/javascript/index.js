const { getCustomer } = require('./service');

module.exports = function handler(id) {
  return getCustomer(id);
};
