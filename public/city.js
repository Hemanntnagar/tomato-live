// Illustrated streets, unrelated to routing data. Keep the same landmarks across reloads.
const route =
  "M140 473 L312 414 Q326 409 321 394 L302 339 Q297 324 312 319 L497 256 Q511 251 507 237 L493 195 Q488 180 503 175 L673 117";
export function drawCity(svg, demo) {
  let seed = 2026;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let grid = "",
    trees = "",
    labels = "",
    roads = "";
  for (let y = -500; y < 1300; y += 85) {
    for (let x = -600; x < 1350; x += 126) {
      const mid = 38 + rand() * 45;
      for (const [a, b] of [
        [0, mid],
        [mid + 4, 119],
      ]) {
        const split = rand() > 0.58 ? 2 : 1;
        for (let j = 0; j < split; j++) {
          const h = 78 / split - 2;
          grid +=
            '<rect x="' +
            (x + a) +
            '" y="' +
            (y + (j * 78) / split) +
            '" width="' +
            (b - a) +
            '" height="' +
            h +
            '" rx="5" fill="' +
            ["#eaeae4", "#e8e9e3", "#ecece7", "#e4e6df", "#e9eae4"][
              Math.floor(rand() * 5)
            ] +
            '"/>';
        }
      }
    }
  }
  for (const [x, y, w, h, angle] of [
    [-50, 26, 249, 186, -20],
    [559, 330, 134, 99, -19],
    [694, 238, 185, 146, -19],
    [48, 538, 190, 157, -18],
    [264, -102, 160, 210, -19],
    [550, 589, 260, 180, -22],
    [33, 273, 65, 48, -19],
    [394, 188, 52, 39, -19],
    [340, 475, 110, 60, -20],
  ]) {
    trees +=
      '<g transform="translate(' +
      x +
      " " +
      y +
      ") rotate(" +
      angle +
      ')"><rect width="' +
      w +
      '" height="' +
      h +
      '" rx="10" fill="#cde4be" stroke="#fcfcf7" stroke-width="5"/>';
    if (w > 120)
      trees +=
        '<path d="M0 ' +
        h * 0.6 +
        "Q" +
        w * 0.7 +
        " " +
        h * 0.7 +
        " " +
        w * 0.6 +
        " 0 M" +
        w * 0.47 +
        " " +
        h * 0.54 +
        "L" +
        w * 0.74 +
        " " +
        h +
        '" stroke="#eaf4d8" stroke-width="4" fill="none"/>';
    for (let i = 0; i < (w * h) / 620; i++) {
      const a = 10 + rand() * (w - 20),
        b = 10 + rand() * (h - 20);
      trees +=
        '<circle cx="' +
        a +
        '" cy="' +
        b +
        '" r="' +
        (3 + rand() * 6) +
        '" fill="' +
        (rand() > 0.6 ? "#aed19e" : "#badbab") +
        '"/>';
    }
    trees += "</g>";
  }
  const streetPaths = [
    ["M-100 428L1000 54", 16],
    ["M-100 555L1000 179", 17],
    ["M-100 305L1000 -70", 12],
    ["M276 750L-30 -120", 15],
    ["M515 800L196 -140", 12],
    ["M698 800L378 -140", 18],
    ["M829 600L580 -120", 13],
    ["M-120 672L520 455Q645 422 768 449L990 513", 14],
    ["M-90 72Q234 282 430 83L670 -150", 14],
    ["M-140 160L250 43L320 -46", 10],
    ["M240 800L430 593Q487 530 607 539L1020 594", 17],
    ["M931 36L696 108L248 262", 12],
    ["M240 160L470 805", 10],
    ["M618 750L886 258", 13],
    ["M795 -100L996 481", 16],
    [route, 18],
  ];
  for (const [p, w] of streetPaths)
    roads +=
      '<path d="' +
      p +
      '" stroke="#dedfd7" stroke-width="' +
      (w + 2) +
      '"/><path d="' +
      p +
      '" stroke="#fffefa" stroke-width="' +
      w +
      '"/>';
  for (const [x, y, angle, text] of [
    [88, 362, -19, "Residency Rd"],
    [247, 178, -19, "Kasturba Rd"],
    [571, 206, -19, "Mahatma Gandhi Rd"],
    [401, 480, -19, "Richmond Rd"],
    [191, 269, 70, "Museum Rd"],
    [612, 372, 71, "Brigade Rd"],
    [390, 642, -43, "Hosur Rd"],
    [680, 549, 7, "Agaram Rd"],
  ]) {
    labels +=
      '<text transform="translate(' +
      x +
      " " +
      y +
      ") rotate(" +
      angle +
      ')" fill="#8f9692" font-size="11" font-weight="550" text-anchor="middle">' +
      text +
      "</text>";
  }
  for (const [x, y, text] of [
    [362, 111, "CENTRAL"],
    [194, 591, "RICHMOND TOWN"],
    [706, 413, "ASHOK NAGAR"],
    [74, 238, "CUBBON"],
  ]) {
    labels +=
      '<text x="' +
      x +
      '" y="' +
      y +
      '" text-anchor="middle" font-size="13" letter-spacing="2" fill="#919b96" font-weight="700">' +
      text +
      "</text>";
  }
  for (const [x, y, name, park] of [
    [109, 118, "Cubbon Park", true],
    [731, 303, "Mayo Hall", false],
    [490, 549, "Market", false],
    [355, 218, "Museum", false],
    [125, 315, "Coffee", false],
    [649, 610, "Park", true],
  ]) {
    labels +=
      '<g transform="translate(' +
      x +
      " " +
      y +
      ')"><circle r="12" fill="' +
      (park ? "#76ad68" : "#a4aba8") +
      '" stroke="#fff" stroke-width="2"/><path d="' +
      (park
        ? "M-4 3L0 -5L4 3H-4M0 3V6"
        : name === "Coffee"
          ? "M-5 -3H2V2Q-1 7-5 2ZM2 -2Q9 -2 2 2"
          : "M-5 -2L0 -5L5 -2ZM-5 5H5M-3 0V3M0 0V3M3 0V3") +
      '" stroke="white" fill="none" stroke-width="1.6" stroke-linejoin="round"/><text y="26" text-anchor="middle" font-size="12" font-weight="650" fill="' +
      (park ? "#52834d" : "#808884") +
      '">' +
      name +
      "</text></g>";
  }
  svg.innerHTML =
    '<g transform="rotate(-19 410 320)">' +
    grid +
    "</g>" +
    trees +
    '<g fill="none" stroke-linecap="round"><path d="M930 353 Q750 560 547 474 T260 570 T-100 695" stroke="#9dd1e4" stroke-width="40"/><path d="M930 353 Q750 560 547 474 T260 570 T-100 695" stroke="#b9dfee" stroke-width="34"/>' +
    roads +
    "</g>" +
    (demo ? labels : "");
}
export { route };
