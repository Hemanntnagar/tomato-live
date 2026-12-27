import { drawCity, route } from "./city.js";
import { followOrder } from "./tracking-client.js";
const el = (id) => document.getElementById(id);
const icons = {
  arrow: "M6 18 18 6M6 6h12v12",
  scan: "M3 8V5a2 2 0 0 1 2-2h3m8 0h3a2 2 0 0 1 2 2v3m0 8v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3M3 12h18",
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2",
  pause: "M8 5h2v14H8zM15 5h2v14h-2z",
  play: "M6 4v16l13-8Z",
  restart: "M3 10a9 9 0 1 1 2 8M3 4v6h6",
  copy: "M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2M5 16q-2 0-2-2V5q0-2 2-2h9q2 0 2 2",
  headset:
    "M3 15v-4a9 9 0 0 1 18 0v6q0 4-5 4h-3M3 11h4v7H5q-2 0-2-2ZM21 11h-4v7h3",
  next: "M9 5l7 7-7 7",
  close: "M6 6l12 12M18 6 6 18",
  pin: "M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  center:
    "M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 1v5m0 12v5M1 12h5m12 0h5M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  plus: "M5 12h14M12 5v14",
  minus: "M5 12h14",
  shop: "M4 12v9h16v-9M2 9l3-6h14l3 6a3.4 3.4 0 0 1-6.7 0 3.3 3.3 0 1 1-6.6 0A3.4 3.4 0 0 1 2 9ZM9 21v-6h6v6",
  home: "M3 10l9-8 9 8v10q0 1-1 1h-6v-7h-4v7H4q-1 0-1-1Z",
  check: "M5 12l5 5L20 7",
  bike: "M8 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0M22 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0M5 17l4-8h6l-4 8H5m6 0-3-10H5m14 10L14 4h-3",
  bag: "M5 7h14l2 14H3ZM9 10V6a3 3 0 1 1 6 0v4",
};
const icon = (name) =>
  '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="' +
  icons[name] +
  '"/></svg>';
document
  .querySelectorAll("[data-i]")
  .forEach((i) => (i.innerHTML = icon(i.dataset.i)));
const map = el("map"),
  line = el("line");
let session,
  controller,
  timer,
  order,
  zoom = 1,
  dx = 0,
  dy = 0,
  drag,
  animation,
  fraction = 0,
  goal = 0,
  moving = true,
  version = 0;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function geometry() {
  const w = map.clientWidth,
    h = map.clientHeight;
  if (!w || !h || !line.hasAttribute("d")) return;
  const scale = Math.min(w / 820, h / 640) * zoom;
  dx = clamp(dx, -w * (zoom - 1) * 0.5, w * (zoom - 1) * 0.5);
  dy = clamp(dy, -h * (zoom - 1) * 0.5, h * (zoom - 1) * 0.5);
  const left = 410 - (w / 2 + dx) / scale,
    top = 320 - (h / 2 + dy) / scale;
  el("view").setAttribute(
    "viewBox",
    [left, top, w / scale, h / scale].join(" "),
  );
  const length = line.getTotalLength();
  const pos = (id, t) => {
    let { x, y } = line.getPointAtLength(length * t);
    if (id === "rider" && el("rider").dataset.at) {
      [x, y] = el("rider").dataset.at.split(",").map(Number);
    }
    el(id).style.left = (x - left) * scale + "px";
    el(id).style.top = (y - top) * scale + "px";
  };
  pos("pickup", 0);
  pos("drop", 1);
  pos("rider", fraction);
  for (const id of ["dots", "traveled"]) {
    const path = el(id);
    path.style.strokeDasharray =
      id === "dots" ? "1 12" : length * fraction + " " + (length + 1);
  }
  el("dots").setAttribute("mask", "url(#done)");
  el("maskline").setAttribute("d", line.getAttribute("d"));
  el("maskline").setAttribute(
    "stroke-dasharray",
    length * fraction + " " + (length + 1),
  );
  el("plus").disabled = zoom >= 2.5;
  el("minus").disabled = zoom <= 1;
  map.classList.toggle("drag", zoom > 1);
}
function center() {
  zoom = 1;
  dx = dy = 0;
  geometry();
}
el("center").onclick = center;
for (const [id, n] of [
  ["plus", 0.5],
  ["minus", -0.5],
])
  el(id).onclick = () => {
    zoom = clamp(zoom + n, 1, 2.5);
    const p = line.getPointAtLength(line.getTotalLength() * fraction);
    const scale = Math.min(map.clientWidth / 820, map.clientHeight / 640);
    dx = (410 - p.x) * scale * (zoom - 1);
    dy = (320 - p.y) * scale * (zoom - 1);
    geometry();
  };
map.onkeydown = (e) => {
  const delta = {
    ArrowLeft: [48, 0],
    ArrowRight: [-48, 0],
    ArrowUp: [0, 48],
    ArrowDown: [0, -48],
  }[e.key];
  if (!delta || zoom <= 1) return;
  e.preventDefault();
  dx += delta[0];
  dy += delta[1];
  geometry();
};
map.onpointerdown = (e) => {
  if (zoom <= 1 || e.target.closest("button")) return;
  map.setPointerCapture(e.pointerId);
  drag = [e.clientX - dx, e.clientY - dy];
};
map.onpointermove = (e) => {
  if (drag) {
    dx = e.clientX - drag[0];
    dy = e.clientY - drag[1];
    geometry();
  }
};
map.onlostpointercapture = () => (drag = null);
function path(d) {
  for (const id of ["base", "line", "traveled", "dots"])
    el(id).setAttribute("d", d);
}
path(route);
drawCity(el("city"), true);
new ResizeObserver(geometry).observe(map);
function position(o) {
  const r = o.location;
  el("rider").hidden = !r;
  el("rider").classList.toggle("off", !r?.online);
  const a = o.pickup,
    b = o.delivery_location;
  if (session.rider) {
    goal =
      o.status === "DELIVERED"
        ? 1
        : clamp(((r?.lat ?? a.lat) - a.lat) / 0.016, 0, 1);
    el("place").textContent = "Bengaluru, IN";
    el("pickup").hidden = false;
  } else {
    // Fit actual pickup, rider and destination on one north-up coordinate grid.
    const pts = [a, b, ...(r ? [r] : [])],
      lon = Math.cos((a.lat * Math.PI) / 180);
    const coords = pts.map((p) => [(p.lng - a.lng) * lon, a.lat - p.lat]);
    const xs = coords.map((p) => p[0]),
      ys = coords.map((p) => p[1]);
    const minX = Math.min(...xs),
      minY = Math.min(...ys),
      w = Math.max(...xs) - minX,
      h = Math.max(...ys) - minY;
    const k = Math.min(535 / (w || 1e-9), 350 / (h || 1e-9));
    const [start, end, here] = coords.map(([x, y]) => [
      410 + (x - minX - w / 2) * k,
      320 + (y - minY - h / 2) * k,
    ]);
    const distance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
    el("pickup").hidden = distance(start, end) < 68;
    el("drop").querySelector("strong").textContent = el("pickup").hidden
      ? "Pickup & drop-off"
      : "Drop-off";
    const picked = o.status === "PICKED_UP";
    const d = here && picked ? [start, here, end] : [start, end];
    path("M" + d.join(" L"));
    goal =
      here && picked
        ? distance(start, here) / Math.max(0.001, line.getTotalLength())
        : o.status === "DELIVERED"
          ? 1
          : 0;
    if (here && !picked) el("rider").dataset.at = here.join(",");
    else delete el("rider").dataset.at;
    el("place").textContent = r
      ? r.lat.toFixed(4) + ", " + r.lng.toFixed(4)
      : "Delivery route";
  }
  el("legend").textContent =
    (session.rider ? "Demo trip · " : "") + "Schematic map";
  cancelAnimationFrame(animation);
  const t = performance.now(),
    from = fraction;
  const smooth =
    session.rider &&
    from > 0 &&
    goal !== from &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches;
  function update(now) {
    const amount = smooth ? clamp((now - t) / 2200, 0, 1) : 1;
    fraction = from + (goal - from) * amount;
    geometry();
    if (amount < 1) animation = requestAnimationFrame(update);
  }
  update(t);
}
const states = ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED"];
const labels = [
  "Order placed",
  "Preparing your food",
  "Ready for pickup",
  "On the way",
  "Delivered",
];
const hints = [
  "Waiting for the restaurant",
  "Your order is in the kitchen",
  "Waiting for your rider",
  "Your rider has picked up your order",
  "Your order has arrived",
];
function connection(msg, live = false) {
  el("connection").textContent = msg;
  el("connection").classList.toggle("on", live);
}
function render(o) {
  order = o;
  el("dashboard").setAttribute("aria-busy", "false");
  el("copy").disabled = el("help").disabled = false;
  const i = states.indexOf(o.status),
    offline = o.location?.online === false;
  if (i === 4 || i < 0) connection("Trip ended");
  else connection(offline ? "Signal lost" : "Live updates", !offline);
  el("ref").textContent = "#" + o.id.slice(0, 8).toUpperCase();
  const estimate = o.eta_minutes;
  el("eta").classList.toggle("text", i === 4 || estimate == null);
  el("eta").innerHTML =
    i === 4
      ? "Delivered"
      : i < 0
        ? "Cancelled"
        : estimate == null
          ? "Pending"
          : estimate + " <span>min</span>";
  el("eta").classList.toggle("long", estimate >= 100);
  el("arrival").textContent =
    i === 4
      ? "Enjoy your meal!"
      : i < 0
        ? "Trip ended"
        : estimate == null
          ? "Waiting for an estimate"
          : "By " +
            new Date(Date.now() + o.eta_seconds * 1000).toLocaleTimeString(
              "en-US",
              { hour: "numeric", minute: "2-digit" },
            );
  el("steps").innerHTML = (i < 0 ? ["Order cancelled"] : labels)
    .map((name, j) => {
      const state =
        j < i || i === 4 ? "past" : j === i || i < 0 ? "current" : "future";
      const img =
        state === "past"
          ? "check"
          : i < 0
            ? "close"
            : ["bag", "shop", "bag", "bike", "home"][j];
      return (
        '<li class="' +
        state +
        '"><i>' +
        icon(img) +
        "</i><div>" +
        name +
        (state === "current" && i >= 0
          ? "<small>" +
            (offline
              ? "Waiting for rider location"
              : j === 0 && !o.paid
                ? "Waiting for payment"
                : hints[j]) +
            "</small>"
          : "") +
        "</div></li>"
      );
    })
    .join("");
  el("steps").querySelector(".current")?.setAttribute("aria-current", "step");
  position(o);
}
async function request(path, token, body) {
  const res = await fetch("/api/" + path, {
    signal: AbortSignal.timeout(10000),
    method: body ? "POST" : "GET",
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok)
    throw Object.assign(Error(data.error?.message || "Request failed"), {
      status: res.status,
    });
  return data;
}
async function connect(s) {
  controller?.abort();
  clearTimeout(timer);
  session = s;
  el("connection").hidden = false;
  el("welcome").hidden = true;
  el("dashboard").hidden = false;
  el("ask").reset();
  el("supportRef").textContent = "#" + s.id.slice(0, 8).toUpperCase();
  controller = new AbortController();
  const signal = controller.signal;
  el("controls").hidden = !s.rider;
  el("drop").querySelector("strong").textContent = "Drop-off";
  el("response").textContent = "";
  connection("Connecting");
  fraction = 0;
  delete el("rider").dataset.at;
  drawCity(el("city"), !!s.rider);
  path(route);
  center();
  try {
    for await (const event of followOrder({ ...s, signal })) {
      if (signal.aborted) return;
      if (event.ended) connection("Reconnecting…");
      else {
        render(event.data);
        if (["DELIVERED", "CANCELLED"].includes(event.data.status)) return;
      }
    }
  } catch (e) {
    if (!signal.aborted) connection(e.message);
  }
}
function playback(label, img) {
  el("play").innerHTML = icon(img) + label;
  el("play").setAttribute("aria-label", label);
  el("play").title = label;
}
async function demo() {
  const v = ++version;
  controller?.abort();
  connection("Connecting");
  el("copy").disabled = el("help").disabled = true;
  el("dashboard").setAttribute("aria-busy", "true");
  clearTimeout(timer);
  el("controls").hidden = false;
  el("play").disabled = true;
  playback("Pause demo", "pause");
  moving = true;
  let progress = 0.34;
  try {
    const s = await request("eval/trip", null, {});
    if (v !== version) return;
    async function step() {
      if (version !== v) return;
      try {
        await request("riders/" + s.rider + "/location", s.riderToken, {
          lat: 12.96 + 0.016 * progress,
          lng: 77.58 + 0.023 * progress,
        });
        if (v !== version) return;
        if (session !== s) connect(s);
        if (progress >= 1) {
          await request("orders/" + s.id + "/status", s.riderToken, {
            status: "DELIVERED",
          });
          if (v !== version) return;
          playback("Replay demo", "restart");
          el("play").onclick = demo;
          return;
        }
        timer = setTimeout(
          () => {
            if (moving) progress = Math.min(1, progress + 0.02);
            step();
          },
          moving ? 2500 : 4000,
        );
      } catch (e) {
        if (v === version) {
          connection("Disconnected");
          playback("Retry", "restart");
          el("play").onclick = demo;
        }
      }
    }
    el("play").onclick = () => {
      moving = !moving;
      if (!moving) {
        cancelAnimationFrame(animation);
        fraction = goal;
        geometry();
      }
      playback(
        moving ? "Pause demo" : "Resume demo",
        moving ? "pause" : "play",
      );
    };
    await step();
  } catch (error) {
    if (v !== version) return;
    if (error.status === 404) {
      el("controls").hidden =
        el("dashboard").hidden =
        el("connection").hidden =
          true;
      el("welcome").hidden = false;
      return;
    }
    connection("Demo unavailable");
    playback("Retry", "restart");
    el("play").onclick = demo;
  } finally {
    if (version === v) el("play").disabled = false;
  }
}
el("restart").onclick = demo;
el("begin").onclick = el("track").onclick = () => el("modal").showModal();
el("help").onclick = () => el("support").showModal();
document
  .querySelectorAll(".close")
  .forEach((btn) => (btn.onclick = () => btn.closest("dialog").close()));
document.querySelectorAll("dialog").forEach(
  (d) =>
    (d.onclick = (e) => {
      const b = d.getBoundingClientRect();
      if (
        e.target === d &&
        (e.clientX < b.left ||
          e.clientX > b.right ||
          e.clientY < b.top ||
          e.clientY > b.bottom)
      )
        d.close();
    }),
);
let attempt = 0;
el("modal").addEventListener("close", () => {
  attempt++;
  el("form").reset();
  el("error").textContent = "";
  el("form").querySelector("button").disabled = false;
});
el("form").onsubmit = async (e) => {
  e.preventDefault();
  const current = ++attempt;
  const fields = new FormData(e.target),
    s = { id: fields.get("order").trim(), token: fields.get("token").trim() };
  el("error").textContent = "";
  if (!s.id || !s.token) {
    el("error").textContent = "Both fields are required.";
    return;
  }
  el("form").querySelector("button").disabled = true;
  try {
    const o = await request("orders/" + encodeURIComponent(s.id), s.token);
    if (current !== attempt || !el("modal").open) return;
    const claims = JSON.parse(
      atob(s.token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/")),
    );
    if (!["customer", "admin"].includes(claims.role))
      throw Error("Enter a customer token to track this order.");
    version++;
    el("modal").close();
    e.target.reset();
    connect(s);
    render(o);
  } catch (error) {
    if (current === attempt) {
      el("form").querySelector("button").disabled = false;
      el("error").textContent =
        error.status === 401
          ? "Check your token or request a new one."
          : error.status === 403
            ? "This token cannot access that order."
            : error.status === 404
              ? "Order not found. Check the order ID."
              : error.message;
    }
  }
};
el("copy").onclick = async () => {
  if (!order) return;
  try {
    await navigator.clipboard.writeText(order.id);
    el("toast").textContent = "Order ID copied";
  } catch {
    el("toast").textContent = order.id;
  }
  setTimeout(() => (el("toast").textContent = ""), 2600);
};
let queryId = 0;
async function ask(question) {
  if (!session || !question.trim()) return;
  const s = session,
    id = ++queryId;
  el("response").textContent = "Checking your order…";
  try {
    const data = await request("support/ask", s.token, {
      order_id: s.id,
      question,
    });
    if (id === queryId && s === session)
      el("response").textContent = data.answer;
  } catch (error) {
    if (id === queryId && s === session)
      el("response").textContent = error.message;
  }
}
el("questions").onclick = (e) => {
  const button = e.target.closest("button");
  if (button) ask(button.textContent);
};
el("ask").onsubmit = (e) => {
  e.preventDefault();
  ask(el("question").value);
};
demo();
