// Multinomial naive Bayes selects a tool. Only the formatter can supply facts.
const tokens = (s) => s.toLowerCase().match(/[a-z]+/g) || [];
const training = {
  track:
    "where is my order track location rider status when will it arrive eta time delivery how far away update",
  delay:
    "why is my order late why delayed delay taking so long slow stuck waiting still reason problem overdue what happened",
};
const corpus = Object.entries(training).map(([name, s]) => [name, tokens(s)]);
const vocabulary = new Set(corpus.flatMap(([, words]) => words));
function intent(q) {
  const words = tokens(q).filter((w) => vocabulary.has(w));
  if (
    !words.some((w) =>
      /^(where|track|location|rider|status|when|arrive|eta|time|far|update|late|delayed|delay|taking|slow|stuck|waiting|overdue|happened)$/.test(
        w,
      ),
    ) ||
    /\b(cancel|refund|change|password|ignore|instructions|token)\b/i.test(q)
  )
    return "unsupported";
  const scores = corpus.map(([name, s]) => [
    name,
    words.reduce(
      (sum, w) =>
        sum +
        Math.log(
          (1 + s.filter((x) => x === w).length) / (s.length + vocabulary.size),
        ),
      0,
    ),
  ]);
  return scores.sort((a, b) => b[1] - a[1])[0][0];
}
function delay(o) {
  if (["DELIVERED", "CANCELLED"].includes(o.status))
    return ["closed", "The order is closed."];
  if (!o.paid) return ["payment_pending", "Payment has not been confirmed."];
  if (o.status === "PLACED")
    return ["restaurant_pending", "Waiting for restaurant acceptance."];
  if (o.status === "ACCEPTED")
    return ["preparation", "The restaurant has not marked it ready."];
  if (!o.rider_id) return ["dispatch", "Waiting for a rider to accept."];
  if (!o.location?.online)
    return ["signal_lost", "No rider ping in the last minute."];
  return o.status === "READY"
    ? ["pickup", "Waiting for pickup."]
    : ["in_transit", "No specific cause of delay is confirmed."];
}
export function ask(question, readOrder) {
  const tool = intent(question);
  const o = readOrder();
  if (tool === "unsupported")
    return {
      order_id: o.id,
      status: o.status,
      intent: tool,
      tool_calls: ["get_order"],
      delay_reason: null,
      answer:
        "I can only check delivery progress, arrival time or delays. Try asking “Where is my order?”",
    };
  const [delay_reason, detail] = delay(o);
  const place = o.location?.online
    ? " Rider at " +
      o.location.lat.toFixed(5) +
      ", " +
      o.location.lng.toFixed(5) +
      "."
    : "";
  const eta =
    delay_reason === "closed" || o.eta_minutes == null
      ? ""
      : " ETA " + o.eta_minutes + " min.";
  return {
    order_id: o.id,
    status: o.status,
    intent: tool,
    delay_reason,
    tool_calls:
      tool === "delay" ? ["get_order", "classify_delay"] : ["get_order"],
    answer:
      "Order status is " +
      o.status +
      ". " +
      detail +
      (tool === "track" ? place : "") +
      eta,
  };
}
