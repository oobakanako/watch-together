// Every line travels at the same pixel speed. Release a lane only once the
// previous tail has crossed the right edge, including a small reading gap.
const queue = [],
  tails = new Map();
let frame = 0;
function drain() {
  frame = 0;
  if (document.hidden || !queue.length || !sky.clientWidth) return;
  const width = sky.clientWidth,
    height = sky.clientHeight;
  const first = Math.max(80, toggle.getBoundingClientRect().bottom + 12);
  const lanes = Math.max(1, Math.floor((height - first - 72) / 46));
  for (let lane = 0; lane < lanes && queue.length; lane++) {
    const prev = tails.get(lane);
    if (
      prev?.isConnected &&
      (prev.style.maxWidth ||
        prev.getBoundingClientRect().right + 32 >
          sky.getBoundingClientRect().right)
    )
      continue;
    const m = queue.shift(),
      line = document.createElement("div");
    line.className = "line";
    line.style.top = first + lane * 46 + "px";
    line.dir = "auto";
    line.append(beam(m.identity), document.createTextNode(m.text));
    sky.append(line);
    tails.set(lane, line);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      line.style.cssText += ";left:5%;max-width:90%;overflow:hidden";
      setTimeout(() => line.remove(), 4500);
      continue;
    }
    // Keep existing comments alive across fullscreen and viewport changes.
    // Pixel coordinates and a shared speed prevent faster lines overtaking.
    const end = -line.offsetWidth - 32;
    const distance = width - end;
    const animation = line.animate(
      [
        { transform: "translateX(" + width + "px)" },
        { transform: "translateX(" + end + "px)" },
      ],
      {
        duration: (distance / 150) * 1000,
        easing: "linear",
      },
    );
    animation.onfinish = animation.oncancel = () => line.remove();
  }
  if (queue.length) frame = requestAnimationFrame(drain);
}
function message(m) {
  if (document.hidden) return;
  if (queue.length >= 48) queue.shift();
  queue.push(m);
  if (!frame) drain();
}
function clearLines() {
  queue.length = 0;
  tails.clear();
  sky.replaceChildren();
  cancelAnimationFrame(frame);
  frame = 0;
}
new ResizeObserver(() => {
  if (!frame && queue.length) drain();
}).observe(sky);
