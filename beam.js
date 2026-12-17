// Boring Avatars Beam, adapted from React to native SVG. MIT license in
// boring-avatars.LICENSE. Upstream d0ff2582a8921b643a89de4a4912be28938a828b.
function beam(seed) {
  const palette = ["#afc7b9", "#ffe1c9", "#fac7b4", "#fca89d", "#998b82"];
  let hash = 0;
  for (const letter of seed)
    hash = (Math.imul(hash, 31) + letter.charCodeAt(0)) | 0;
  const n = Math.abs(hash);
  const even = (index) => Math.floor(n / 10 ** index) % 2 === 0;
  const unit = (range, index) => (n % range) * (index && even(index) ? -1 : 1);
  const shift = (i) => {
    const value = unit(10, i);
    return value < 5 ? value + 4 : value;
  };
  const x = shift(1),
    y = shift(2),
    spread = unit(5),
    mouth = 19 + unit(3);
  const svg = (tag, attrs, parent) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs))
      el.setAttribute(key, value);
    parent?.append(el);
    return el;
  };
  const image = svg("svg", {
    viewBox: "0 0 36 36",
    class: "avatar",
    "aria-hidden": "true",
  });
  svg("rect", { width: 36, height: 36, fill: palette[(n + 13) % 5] }, image);
  svg(
    "rect",
    {
      width: 36,
      height: 36,
      rx: even(1) ? 36 : 6,
      fill: palette[n % 5],
      transform: `translate(${x} ${y}) rotate(${unit(360)} 18 18) scale(${1 + unit(3) / 10})`,
    },
    image,
  );
  const face = svg(
    "g",
    {
      fill: "#000",
      transform: `translate(${x > 6 ? x / 2 : unit(8, 1)} ${y > 6 ? y / 2 : unit(7, 2)}) rotate(${unit(10, 3)} 18 18)`,
    },
    image,
  );
  svg(
    "path",
    even(2)
      ? {
          d: `M15 ${mouth}c2 1 4 1 6 0`,
          stroke: "#000",
          fill: "none",
          "stroke-linecap": "round",
        }
      : { d: `M13,${mouth} a1,0.75 0 0,0 10,0` },
    face,
  );
  for (const pos of [14 - spread, 20 + spread])
    svg("rect", { x: pos, y: 14, width: 1.5, height: 2, rx: 1 }, face);
  return image;
}
