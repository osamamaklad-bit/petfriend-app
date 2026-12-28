/* The words of a shipment's status, shared by Shipment tracking and the order card of the home screen. */
window.pfShip = (function () {
  const FINAL = { done: 1, back: 1, stop: 1 };
  const GROUP = { bad: 'Needs attention', out: 'Out for delivery', way: 'On its way', wait: 'Not picked up yet', new: 'Status not read yet', sent: 'Handed over', done: 'Delivered', back: 'Returned to the store', stop: 'Shipment cancelled' };
  const TONE = { bad: 'bad', out: 'warn', done: 'ok', back: 'warn' };
  // Bosta's codes (docs.bosta.co, "Get Shipment Status via Webhook"); a status not listed is shown as Bosta writes it
  const CODE = { 10: 'Pickup requested', 11: 'Waiting for a route', 20: 'Courier assigned for pickup', 21: 'Picked up from the store', 22: 'Picking up from the customer', 23: 'Picked up from the customer',
    24: 'At the Bosta warehouse', 25: 'Prepared at the warehouse', 30: 'Moving between Bosta warehouses', 41: 'Out for delivery', 45: 'Delivered', 46: 'Returned to the store', 47: 'Delivery attempt failed',
    48: 'Ended by Bosta', 49: 'Shipment cancelled', 60: 'Returned to stock', 100: 'Lost', 101: 'Shipment damaged', 102: 'Under investigation', 103: 'Waiting for a decision from the store', 104: 'Shipment archived', 105: 'Shipment on hold' };
  const WHY = { 1: 'The customer was not at the address', 2: 'The customer changed the address', 3: 'The customer asked to postpone', 4: 'The customer wants to open the shipment', 5: 'The address or phone is wrong or unclear',
    6: 'The store asked to cancel', 7: 'The customer does not answer', 8: 'The customer refused the shipment', 12: 'The address is outside Bosta coverage', 13: 'The address is unclear', 14: 'The phone number is wrong',
    20: 'The store changed its address', 21: 'The store asked to postpone', 22: 'The store address or phone is unclear', 23: 'The store did not answer', 24: 'The store refused the shipment', 25: 'The store was closed',
    26: 'The shipment is damaged', 27: 'The shipment is empty', 28: 'The shipment is incomplete', 29: 'The shipment is not ours', 30: 'The shipment was opened', 100: 'Bad weather', 101: 'Suspicious customer' };
  const typeOf = (t) => /exchange/i.test(t) ? 'Exchange' : /rto/i.test(t) ? 'Coming back to the store' : /return.*pickup|crp/i.test(t) ? 'Return from the customer' : '';
  /** { text, raw: Bosta's own words (not translated), tone, back: on its way back to the store } */
  function status(x) {
    const back = x.code === 41 && x.group === 'way';               // Bosta's 41 also means "on its way back to you"
    const known = back ? 'On its way back to the store' : CODE[x.code] || (x.carrier !== 'Bosta' && x.group === 'bad' ? CODE[47] : '');
    const text = known || (x.state && x.group !== 'new' ? x.state : GROUP[x.group]);
    return { text: text, raw: !known && text === x.state && !!x.state, tone: TONE[x.group] || '', back: back };
  }
  /** The number as wa.me wants it: Egyptian mobiles, or a full foreign number; else '' (a landline). */
  function waNumber(tel) {
    const d = tel.replace(/^\+|^00/, ''), eg = /^(?:20|0)?(1[0125]\d{8})$/.exec(d);
    if (eg) return '20' + eg[1];
    return d !== tel && !/^20/.test(d) && /^\d{8,15}$/.test(d) ? d : '';
  }
  return { FINAL: FINAL, GROUP: GROUP, CODE: CODE, WHY: WHY, typeOf: typeOf, status: status, waNumber: waNumber };
})();
