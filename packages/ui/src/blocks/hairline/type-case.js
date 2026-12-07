/**
 * type-case：一只浅浅的活字盘，薄壁隔出九格，九格全空。虚线字模标出
 * 一个模型本该占的位置，指针点到哪格，它就跟到哪格；读数说出格号与所载数量（零）。
 * 模式：空位提示。位置用 700ms tween，字模高度用 spring；命中按静止格心。
 */
const {
  Cam, facing, fit, mk, pointer, poly, prism, proj, register, reflect, rings,
  solid, put, disposer, spring, stepS, tdone, tset, tval, tween,
} = HL;

const SIDE = 148, CELL = 44, W = 4, ZW = 8, ZB = 9;
const CX = (i) => W + CELL / 2 + i * (CELL + W);    // 26, 74, 122
const REST = 1;

// 薄壁：外框四面加两道横、两道竖，按远到近排好。
const WALLS = [
  [0, 0, 148, W], [0, 0, W, 148], [48, W, 52, 144], [W, 48, 144, 52],
  [96, W, 100, 144], [W, 96, 144, 100], [144, 0, 148, 148], [0, 144, 148, 148],
];

function mount({ stage, svg, read }, value) {
  const bag = disposer();

  const C = Cam(45, 0.5, 1.5);
  fit(C, [[0, 0, -16], [SIDE, 0, -16], [SIDE, SIDE, -16], [0, SIDE, -16], [CX(1), CX(0), 22], [CX(2), CX(2), 22]], 200, 166);
  const P = proj(C), front = facing(C);
  const g = mk("g", {}, svg);

  const [or, oi] = rings(0, 0, SIDE, SIDE, 6, 2);
  reflect(svg, g, P, front, or, -16, 10);
  put(solid(g), prism(P, front, or, oi, -16, 0));

  for (const [x0, y0, x1, y1] of WALLS) {
    const [r, i] = rings(x0, y0, x1, y1, 1.5, 0.8);
    put(solid(g), prism(P, front, r, i, 0, ZW));
  }

  // 虚线字模：静止时停在某一格，指针点哪格就滑到哪格。
  const gx = tween(CX(REST)), gy = tween(CX(0));
  const gz = spring(value, { eps: 0.05 });
  const gs = mk("path", { class: "nf dash hi" }, g);
  const gc = mk("path", { class: "nf dash lo" }, g);

  let lx = NaN, ly = NaN, lz = NaN;
  const B = register(stage, (_dt, now) => {
    let moving = false;
    if (!tdone(gx, now) || !tdone(gy, now) || stepS(gz, _dt)) moving = true;
    const x = tval(gx, now), y = tval(gy, now), z = Math.max(1.5, gz.x);
    if (x !== lx || y !== ly || z !== lz) {
      lx = x; ly = y; lz = z;
      const [r0, r1] = rings(x - 15, y - 15, x + 15, y + 15, 3, 1.1);
      const q = prism(P, front, r0, r1, ZB, ZB + z);
      gs.setAttribute("d", q.sil);
      gc.setAttribute("d", q.crease);
    }
    return moving;
  });
  bag.add(B.unregister);

  const cen = [];
  for (let k = 0; k < 9; k++) cen.push(P(CX(k % 3), CX(Math.floor(k / 3)), 0));

  /** 按静止格心取最近的一格；66 像素之外回到静止。 */
  function pick(p) {
    let best = -1, bd = 66;
    for (let k = 0; k < 9; k++) {
      const d = Math.hypot(p[0] - cen[k][0], p[1] - cen[k][1]);
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  }

  let act = -1;
  function setActive(k) {
    if (k === act) return;
    act = k;
    const now = performance.now(), c = k < 0 ? REST : k;
    tset(gx, CX(c % 3), now, 0);
    tset(gy, CX(Math.floor(c / 3)), now, 0);
    read.textContent = k < 0 ? "rest" : `格 ${k + 1} · 0`;
    B.wake();
  }

  bag.add(pointer(stage, { move: (p) => setActive(pick(p)), leave: () => setActive(-1) }));
  bag.add(() => svg.replaceChildren());
  B.wake();

  return {
    set: (v) => { gz.t = v; B.wake(); },
    destroy: bag.dispose,
  };
}

hairline({
  name: "type-case",
  means: "一只浅浅的活字盘，薄壁隔出九格，九格全空；虚线字模标出一个模型本该占据的位置，指针点到哪格，它就跟到哪格。",
  rules: [1, 4, 5, 8],
  range: [5, 9, 13],
  tour: [[251, 120], [149, 120], [200, 196], null],
  mount,
});
