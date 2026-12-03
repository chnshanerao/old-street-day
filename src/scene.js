const W = 720;
const H = 560;
const ink = '#292e26';

export const DIRECTIONS = Object.freeze([
  { label: '上', x: .5, y: .16 },
  { label: '右上', x: .81, y: .2 },
  { label: '右', x: .88, y: .5 },
  { label: '右下', x: .81, y: .8 },
  { label: '下', x: .5, y: .84 },
  { label: '左下', x: .19, y: .8 },
  { label: '左', x: .12, y: .5 },
  { label: '左上', x: .19, y: .2 },
].map(direction => Object.freeze(direction)));

const clutterGrid = Array.from({ length: 80 }, (_, i) => ({
  x: 36 + (i % 10) * 72,
  y: 35 + Math.floor(i / 10) * 70,
})).filter(({ x, y }) => {
  if (x > 235 && x < 485 && y > 150 && y < 405) return false;
  // Reserve every possible target position equally so the gaps cannot reveal the answer.
  return DIRECTIONS.every(direction => Math.hypot(x - direction.x * W, y - direction.y * H) >= 72);
});
const clutterPositions = clutterGrid.map((_, i) => clutterGrid[(i * 13) % clutterGrid.length]);

function clutter(ctx, count) {
  for (let i = 0; i < count; i++) {
    const { x, y } = clutterPositions[i];
    ctx.save();ctx.translate(x, y);
    ctx.fillStyle = ink;
    ctx.beginPath();
    if (count === 36 && i % 6 === 0) {
      ctx.moveTo(-22, 24);
      ctx.bezierCurveTo(-22, -10, -10, -28, 2, -28);
      ctx.bezierCurveTo(17, -28, 22, 3, 22, 24);
      ctx.quadraticCurveTo(0, 28, -22, 24);
    } else if (count === 36 && i % 6 === 3) {
      ctx.moveTo(-20, 21);
      ctx.bezierCurveTo(-22, 2, -5, -3, -15, -23);
      ctx.bezierCurveTo(-9, -28, 17, -28, 20, -20);
      ctx.bezierCurveTo(22, -1, 5, 5, 16, 24);
      ctx.bezierCurveTo(7, 28, -17, 28, -20, 21);
    } else {
      ctx.roundRect(-22, -28, 44, 56, 10);
    }
    ctx.fill();ctx.restore();
  }
}

function background(ctx) {
  ctx.fillStyle = '#eee9d9';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#d4cfba';
  ctx.lineWidth = 1;
  for (let y = 70; y < H; y += 100) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(220, y - 4, 470, y + 5, W, y);
    ctx.stroke();
  }
  ctx.fillStyle = '#e2dbc5';
  ctx.beginPath();
  ctx.ellipse(W / 2, H / 2 + 75, 185, 40, 0, 0, Math.PI * 2);
  ctx.fill();
}

function bun(ctx, x, y, scale, silhouette) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.moveTo(-125, 52);
  ctx.bezierCurveTo(-135, -13, -78, -77, -15, -91);
  ctx.bezierCurveTo(-4, -110, 17, -110, 28, -87);
  ctx.bezierCurveTo(94, -64, 127, -14, 125, 52);
  ctx.bezierCurveTo(93, 85, -91, 85, -125, 52);
  ctx.fillStyle = silhouette ? ink : '#f6e9ca';
  ctx.fill();
  ctx.strokeStyle = silhouette ? ink : '#675c44';
  ctx.lineWidth = 5;
  ctx.stroke();
  if (!silhouette) {
    ctx.strokeStyle = '#9d8a61';
    ctx.lineWidth = 4;
    for (const x2 of [-67, -22, 26, 68]) {
      ctx.beginPath();
      ctx.moveTo(7, -85);
      ctx.quadraticCurveTo(x2, -38, x2, 7);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function dough(ctx, x, y, scale, silhouette) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.rotate(.28);
  for (const dx of [-35, 33]) {
    ctx.beginPath();
    ctx.moveTo(dx - 24, 113);
    ctx.bezierCurveTo(dx - 42, 62, dx - 29, -80, dx - 17, -112);
    ctx.bezierCurveTo(dx + 3, -135, dx + 35, -111, dx + 26, -74);
    ctx.bezierCurveTo(dx + 45, -32, dx + 20, 7, dx + 31, 48);
    ctx.bezierCurveTo(dx + 25, 117, dx - 6, 140, dx - 24, 113);
    ctx.fillStyle = silhouette ? ink : '#d2a051';
    ctx.fill();
    ctx.strokeStyle = silhouette ? ink : '#795c31';
    ctx.lineWidth = 4;
    ctx.stroke();
    if (!silhouette) {
      ctx.strokeStyle = '#b68139';
      ctx.lineWidth = 3;
      for (let y2 = -80; y2 <= 80; y2 += 35) {
        ctx.beginPath();ctx.moveTo(dx - 16, y2);ctx.lineTo(dx + 17, y2 + 8);ctx.stroke();
      }
    }
  }
  ctx.restore();
}

function fixation(ctx) {
  ctx.strokeStyle = '#59654c';
  ctx.lineWidth = 3;
  ctx.beginPath();ctx.arc(360, 260, 34, 0, Math.PI * 2);ctx.stroke();
  ctx.lineWidth = 4;
  ctx.beginPath();ctx.moveTo(348, 260);ctx.lineTo(372, 260);ctx.moveTo(360, 248);ctx.lineTo(360, 272);ctx.stroke();
}

function mask(ctx) {
  ctx.fillStyle = '#eee9d9';ctx.fillRect(0, 0, W, H);
  for (let row = 0; row < 12; row++) {
    for (let col = 0; col < 16; col++) {
      const seed = (row * 29 + col * 17 + row * col * 7) % 19;
      ctx.fillStyle = ['#30382d', '#d2cbb4', '#6b725a', '#eee9d9'][seed % 4];
      ctx.beginPath();
      ctx.ellipse(col * 48 + 12, row * 49 + 12, 31 + seed, 17 + seed, seed * .24, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function doorways(ctx) {
  ctx.strokeStyle = '#a9ae98';
  ctx.lineWidth = 2;
  for (const { x, y } of DIRECTIONS) {
    ctx.beginPath();ctx.arc(x * W, y * H, 39, 0, Math.PI * 2);ctx.stroke();
  }
}

function neighbor(ctx, direction) {
  const { x, y } = DIRECTIONS[direction];
  ctx.save();ctx.translate(x * W, y * H);
  ctx.fillStyle = ink;
  ctx.beginPath();ctx.arc(0, -19, 13, 0, Math.PI * 2);ctx.fill();
  ctx.beginPath();ctx.moveTo(-26, 31);
  ctx.bezierCurveTo(-27, -10, 27, -10, 26, 31);
  ctx.lineTo(-26, 31);ctx.fill();
  ctx.restore();
}

export const MEMORY_GUESTS = Object.freeze([
  { id: 0, name: '李婶' },
  { id: 1, name: '王伯' },
  { id: 2, name: '张老师' },
  { id: 3, name: '小刘' },
  { id: 4, name: '周姐' },
  { id: 5, name: '陈叔' },
  { id: 6, name: '赵姨' },
  { id: 7, name: '小林' },
].map(guest => Object.freeze(guest)));

const memoryInk = '#46513e';
const memoryPaper = '#f3efdf';
const memoryPortraits = [
  {
    face: [[-99, -73], [-104, -126, -52, -145, 0, -141], [62, -145, 105, -107, 104, -53], [111, -8, 119, 48, 88, 86], [65, 117, 27, 133, 0, 133], [-40, 131, -81, 111, -98, 76], [-119, 39, -109, -29, -99, -73]],
    back: [[-104, 24], [-128, -36, -118, -120, -70, -143], [-79, -182, -12, -194, 13, -167], [79, -175, 120, -123, 113, -54], [121, -21, 113, 3, 103, 25]],
    hair: [
      [[-104, -12], [-116, -88, -108, -133, -49, -146], [5, -164, 93, -148, 109, -91], [116, -59, 110, -31, 103, -15], [99, -57, 83, -85, 65, -91], [39, -97, 11, -116, -4, -123], [-31, -87, -77, -96, -92, -46], [-98, -26, -97, -21, -104, -12]],
    ],
    hairLines: [[[-91, -93], [-57, -126, -27, -112, -7, -141]], [[14, -142], [48, -115, 78, -126, 96, -86]], [[-53, -158], [-39, -176, -9, -169, 1, -159]]],
    brows: [[[-76, -32], [-60, -49, -29, -46, -20, -30], [-47, -39, -76, -32]], [[21, -30], [36, -46, 63, -49, 79, -32], [52, -38, 21, -30]]],
    eyes: [[[-76, -3], [-59, -20, -37, -19, -21, -2], [-48, -10, -76, -3]], [[22, -2], [39, -20, 62, -19, 78, -3], [50, -9, 22, -2]]],
    pupils: [[-48, -8, 4, 3], [50, -8, 4, 3]],
    nose: [[[-7, 0], [-10, 20, -22, 30, -15, 39], [-5, 48, 12, 47, 21, 38]], [[-26, 38], [-22, 29, -15, 34]], [[19, 34], [29, 32, 29, 41]]],
    mouth: [[-43, 68], [-18, 89, 17, 94, 45, 66]],
    details: [[[-29, 96], [-1, 104, 26, 96]], [[-76, 22], [-59, 31, -37, 25]], [[37, 25], [61, 31, 79, 21]], [[-43, 46], [-57, 54, -53, 68]], [[44, 46], [56, 54, 54, 65]], [[-82, 2], [-91, -2]], [[83, 1], [92, -4]]],
  },
  {
    face: [[-97, -82], [-97, -124, -53, -150, 0, -150], [54, -150, 98, -126, 99, -79], [103, -24, 103, 29, 93, 69], [86, 110, 51, 134, 15, 139], [-31, 144, -75, 127, -91, 93], [-108, 48, -100, -30, -97, -82]],
    hair: [
      [[-95, -29], [-119, -63, -112, -112, -75, -134], [-68, -139, -61, -139, -55, -139], [-88, -110, -85, -75, -84, -52], [-88, -40, -89, -32, -95, -29]],
      [[59, -138], [96, -134, 118, -99, 109, -53], [103, -37, 99, -32, 95, -29], [85, -68, 94, -105, 59, -138]],
    ],
    hairLines: [[[-102, -76], [-101, -106, -84, -117]], [[95, -113], [105, -84, 101, -61]]],
    brows: [[[-79, -35], [-59, -48, -29, -39, -20, -23], [-49, -31, -78, -27]], [[20, -23], [39, -43, 68, -46, 81, -32], [55, -29, 24, -19]]],
    eyes: [[[-76, 0], [-59, -12, -38, -9, -23, 3], [-48, 11, -76, 0]], [[24, 3], [42, -11, 65, -12, 80, -1], [55, 11, 24, 3]]],
    pupils: [[-48, 1, 5, 5], [53, 0, 5, 5]],
    nose: [[[0, -15], [-5, 9, -15, 31, -18, 43], [-12, 57, 12, 58, 23, 44], [21, 33, 14, 29]], [[-24, 41], [-32, 53, -17, 56]], [[23, 45], [32, 54, 21, 57]]],
    mouth: [[-43, 85], [-17, 78, 11, 85, 43, 77]],
    details: [[[-48, -93], [-8, -104, 39, -95]], [[-57, -73], [-5, -82, 53, -75]], [[-71, 21], [-47, 31, -27, 20]], [[28, 21], [52, 29, 75, 18]], [[-40, 50], [-54, 66, -49, 87]], [[44, 48], [56, 62, 50, 82]], [[-23, 101], [0, 107, 28, 98]], [[-76, 49], [-69, 69, -70, 79]]],
  },
  {
    face: [[-87, -91], [-74, -132, -33, -146, 13, -139], [65, -136, 90, -104, 90, -59], [97, -16, 88, 54, 72, 91], [53, 125, 22, 142, -5, 139], [-37, 135, -65, 112, -77, 83], [-94, 40, -98, -48, -87, -91]],
    hair: [
      [[-89, -17], [-105, -49, -110, -105, -84, -134], [-51, -170, 9, -160, 31, -148], [71, -150, 103, -115, 99, -65], [98, -40, 93, -27, 87, -19], [82, -67, 76, -96, 42, -115], [22, -87, -32, -97, -67, -74], [-80, -61, -80, -41, -89, -17]],
    ],
    hairLines: [[[-80, -105], [-42, -132, 10, -111, 31, -136]], [[-79, -123], [-46, -150, -5, -130, 18, -144]], [[49, -132], [75, -124, 90, -95, 89, -65]]],
    brows: [[[-73, -34], [-51, -42, -32, -40, -22, -34], [-49, -36, -73, -30]], [[21, -35], [43, -46, 63, -44, 76, -35], [49, -38, 21, -31]]],
    eyes: [[[-70, -2], [-55, -15, -37, -13, -23, -1], [-45, 8, -70, -2]], [[23, -1], [37, -13, 55, -14, 72, -3], [49, 9, 23, -1]]],
    pupils: [[-47, -1, 5, 6], [48, -1, 5, 6]],
    nose: [[[-2, -7], [-3, 16, -7, 33, -9, 45], [0, 51, 11, 48, 17, 43]], [[-13, 47], [-17, 50, -13, 53]]],
    mouth: [[-30, 78], [-10, 84, 13, 84, 33, 73]],
    details: [[[-16, 96], [1, 99, 20, 93]], [[-67, 32], [-49, 38, -31, 33]], [[32, 33], [50, 36, 65, 30]], [[-32, 52], [-42, 62, -38, 73]], [[34, 51], [41, 57, 39, 66]]],
    glasses: true,
  },
  {
    face: [[-95, -84], [-84, -132, -40, -144, 8, -138], [54, -141, 91, -109, 98, -63], [105, -19, 88, 46, 65, 80], [47, 108, 25, 132, 1, 139], [-18, 139, -50, 111, -73, 81], [-100, 45, -106, -31, -95, -84]],
    hair: [
      [[-97, -19], [-114, -65, -120, -110, -95, -127], [-105, -140], [-76, -137], [-80, -157], [-46, -148], [-27, -175], [-10, -151], [19, -165], [22, -149], [63, -158, 107, -126, 105, -94], [117, -83, 106, -43, 95, -25], [91, -58, 83, -80, 65, -96], [46, -71], [44, -102], [15, -84], [17, -110], [-13, -86], [-10, -112], [-59, -92, -83, -80, -86, -45], [-97, -19]],
    ],
    hairLines: [[[-81, -116], [-46, -134, -20, -129]], [[10, -140], [40, -144, 67, -126]], [[72, -118], [87, -106, 94, -79]]],
    brows: [[[-77, -34], [-47, -49, -20, -38], [-19, -30], [-46, -39, -75, -27]], [[20, -38], [50, -54, 78, -43], [78, -35], [48, -44, 21, -30]]],
    eyes: [[[-74, -5], [-55, -22, -33, -17, -21, -2], [-48, 12, -74, -5]], [[22, -5], [38, -24, 61, -23, 78, -11], [52, 7, 22, -5]]],
    pupils: [[-47, -5, 6, 8], [49, -10, 6, 8]],
    nose: [[[-2, 5], [-3, 21, -12, 33, -9, 38], [-1, 45, 13, 42, 20, 35]], [[14, 28], [24, 28, 25, 35]]],
    mouth: [[-41, 67], [-12, 81, 21, 73, 44, 58], [31, 90, -7, 103, -30, 81], [-41, 67]],
    openMouth: true,
    details: [[[-29, 75], [-6, 83, 24, 73]], [[-10, 108], [8, 110, 22, 103]], [[-49, 53], [-56, 58, -54, 67]], [[49, 48], [57, 52, 55, 60]]],
  },
  {
    face: [[-91, -89], [-77, -126, -35, -146, 6, -141], [60, -142, 95, -104, 96, -62], [101, -21, 86, 43, 66, 80], [47, 111, 25, 136, 0, 140], [-32, 133, -57, 112, -76, 77], [-97, 39, -102, -45, -91, -89]],
    back: [[-112, 117], [-129, 36, -128, -64, -100, -115], [-68, -169, 25, -169, 69, -138], [119, -117, 129, -24, 116, 109], [95, 132, 68, 137, 49, 126], [-70, 129, -91, 124, -112, 117]],
    hair: [
      [[-107, 86], [-124, 14, -122, -89, -85, -127], [-48, -160, 26, -158, 68, -132], [111, -104, 121, -27, 105, 90], [89, 61, 85, -9, 78, -51], [44, -59, 13, -89, -1, -115], [-17, -83, -53, -57, -85, -57], [-89, 1, -83, 49, -107, 86]],
    ],
    hairLines: [[[-20, -139], [-78, -125, -99, -38, -100, 37]], [[15, -137], [58, -122, 95, -68, 100, 35]], [[31, -138], [85, -119, 109, -58, 109, -5]]],
    brows: [[[-72, -29], [-47, -36, -24, -30], [-24, -25], [-47, -29, -72, -25]], [[22, -31], [50, -43, 74, -32], [73, -27], [48, -35, 23, -26]]],
    eyes: [[[-75, -2], [-58, -22, -33, -18, -20, -1], [-44, 15, -66, 9, -75, -2]], [[21, -2], [38, -21, 63, -20, 77, -5], [58, 12, 32, 13, 21, -2]]],
    pupils: [[-46, -2, 7, 9], [49, -3, 7, 9]],
    nose: [[[1, 7], [0, 24, -6, 33, -10, 36], [-4, 43, 9, 43, 17, 36]], [[-16, 34], [-20, 40, -13, 42]]],
    mouth: [[-31, 73], [-17, 65, -8, 67, -1, 71], [9, 64, 21, 69, 31, 73], [10, 92, -15, 89, -31, 73]],
    details: [[[-29, 74], [-2, 79, 29, 73]], [[-12, 98], [0, 101, 14, 97]], [[-73, -2], [-81, -7]], [[76, -5], [83, -11]]],
  },
  {
    face: [[-98, -93], [-90, -131, -41, -144, 7, -139], [60, -140, 94, -122, 99, -77], [103, -18, 111, 44, 93, 88], [80, 118, 39, 136, 0, 134], [-39, 137, -78, 123, -94, 97], [-109, 54, -104, -31, -98, -93]],
    hair: [
      [[-99, -28], [-109, -62, -116, -105, -97, -125], [-95, -143, -72, -153, -55, -147], [-41, -165, -14, -164, 1, -153], [22, -165, 48, -158, 56, -148], [80, -153, 103, -137, 104, -116], [116, -96, 109, -53, 99, -28], [89, -64, 88, -84, 82, -100], [62, -89, 44, -99, 31, -105], [6, -88, -17, -101, -28, -107], [-44, -91, -68, -100, -81, -95], [-91, -75, -87, -49, -99, -28]],
    ],
    hairLines: [[[-84, -122], [-64, -139, -44, -122]], [[-28, -137], [-9, -147, 10, -129]], [[30, -133], [52, -143, 72, -121]]],
    brows: [[[-81, -34], [-48, -38, -19, -31], [-22, -19], [-52, -26, -80, -24]], [[18, -31], [48, -40, 81, -32], [80, -22], [49, -29, 22, -21]]],
    eyes: [[[-76, 0], [-55, -10, -36, -6, -23, 3], [-51, 9, -76, 0]], [[23, 3], [40, -8, 62, -10, 79, 0], [52, 10, 23, 3]]],
    pupils: [[-48, 1, 5, 4], [50, 1, 5, 4]],
    nose: [[[2, -6], [11, 8, 9, 29, 19, 39], [34, 52, 13, 66, -4, 56], [-18, 57, -30, 49, -20, 39]], [[-18, 48], [-9, 43, -4, 50]], [[15, 49], [22, 46, 24, 51]]],
    mouth: [[-45, 82], [-21, 93, 14, 91, 45, 77]],
    details: [[[-25, 104], [1, 112, 30, 100]], [[-44, 49], [-52, 58, -51, 70]], [[45, 46], [53, 59, 51, 67]], [[-67, 20], [-48, 26, -29, 20]], [[30, 21], [50, 28, 70, 20]], [[-47, -70], [-12, -75, 27, -70]]],
  },
  {
    face: [[-78, -95], [-61, -128, -22, -144, 16, -136], [59, -135, 85, -99, 86, -64], [91, -26, 107, 8, 98, 39], [82, 75, 54, 85, 45, 109], [25, 137, -3, 143, -26, 126], [-47, 112, -53, 91, -72, 75], [-100, 51, -105, 16, -96, -17], [-89, -45, -92, -72, -78, -95]],
    back: [[-98, 38], [-125, 16, -114, -12, -119, -35], [-138, -58, -126, -84, -108, -94], [-120, -129, -92, -147, -71, -144], [-64, -174, -22, -178, -8, -161], [11, -180, 45, -171, 53, -150], [89, -161, 113, -134, 108, -112], [134, -100, 130, -67, 117, -53], [134, -27, 117, 3, 106, 18], [104, 35, 95, 45, 86, 49]],
    hair: [
      [[-98, -7], [-114, -38, -110, -88, -91, -114], [-69, -143, -16, -165, 18, -144], [57, -158, 97, -125, 104, -98], [112, -67, 103, -36, 92, -18], [89, -62, 81, -81, 64, -92], [54, -69, 19, -79, 18, -102], [0, -74, -33, -79, -37, -99], [-54, -76, -77, -75, -80, -48], [-85, -21, -89, -15, -98, -7]],
    ],
    hairLines: [[[-92, -105], [-94, -132, -56, -138, -58, -113]], [[-40, -129], [-34, -154, 5, -153, 3, -126]], [[28, -128], [48, -150, 74, -124, 65, -112]], [[80, -105], [99, -114, 111, -88, 97, -75]]],
    brows: [[[-74, -30], [-58, -46, -35, -46, -20, -31], [-45, -37, -73, -26]], [[21, -29], [38, -38, 58, -34, 75, -21], [49, -29, 22, -24]]],
    eyes: [[[-74, 0], [-56, -14, -32, -12, -21, 2], [-43, 13, -66, 8, -74, 0]], [[23, 5], [40, -7, 63, -5, 76, 9], [48, 15, 23, 5]]],
    pupils: [[-47, 1, 5, 5], [49, 6, 5, 4]],
    nose: [[[0, -6], [-6, 20, -15, 43, -9, 53], [1, 62, 11, 53, 14, 43]], [[-19, 47], [-25, 54, -13, 59]], [[14, 49], [24, 52, 19, 57]]],
    mouth: [[-26, 84], [-11, 77, -3, 79, 3, 84], [13, 80, 21, 82, 29, 87]],
    details: [[[-18, 93], [4, 99, 20, 92]], [[-33, 62], [-46, 73, -41, 91]], [[35, 63], [44, 76, 37, 94]], [[-69, 24], [-47, 34, -25, 22]], [[27, 27], [49, 37, 72, 27]], [[-81, 2], [-92, -3]], [[-82, 10], [-94, 14]], [[80, 11], [91, 7]], [[80, 18], [90, 22]], [[-42, -62], [-7, -70, 29, -60]], [[-12, 114], [3, 120, 19, 111]]],
  },
  {
    face: [[-98, -80], [-88, -123, -43, -141, 4, -140], [54, -142, 94, -114, 102, -69], [109, -21, 113, 26, 94, 61], [78, 93, 47, 122, 15, 133], [-21, 143, -59, 123, -83, 89], [-109, 55, -108, -33, -98, -80]],
    hair: [
      [[-101, -22], [-123, -64, -120, -101, -98, -126], [-108, -147, -80, -166, -59, -155], [-43, -177, -9, -169, 2, -155], [29, -174, 66, -152, 70, -137], [101, -142, 120, -111, 108, -90], [123, -67, 112, -38, 101, -22], [91, -44, 92, -63, 83, -83], [69, -66, 39, -74, 35, -94], [26, -64, -3, -58, -28, -73], [-3, -86, -5, -99, -14, -109], [-34, -77, -61, -68, -82, -81], [-90, -63, -91, -44, -101, -22]],
    ],
    hairLines: [[[-91, -125], [-69, -145, -42, -129, -51, -111]], [[-17, -146], [12, -161, 41, -132, 22, -112]], [[54, -126], [77, -143, 103, -113, 86, -101]], [[-85, -97], [-63, -89, -35, -117]]],
    brows: [[[-79, -35], [-61, -54, -32, -49, -19, -35], [-20, -28], [-49, -40, -77, -27]], [[22, -34], [40, -52, 68, -58, 82, -41], [79, -32], [53, -42, 23, -26]]],
    eyes: [[[-79, -1], [-66, -21, -37, -21, -21, -2], [-30, 20, -62, 20, -79, -1]], [[23, -3], [37, -26, 66, -27, 82, -9], [70, 16, 37, 18, 23, -3]]],
    pupils: [[-49, -1, 7, 10], [53, -5, 7, 10]],
    nose: [[[-3, 11], [-7, 25, -20, 30, -21, 39], [-12, 50, 13, 48, 24, 37]], [[-21, 39], [-13, 33, -5, 40]], [[10, 39], [18, 31, 25, 37]]],
    mouth: [[-40, 67], [-14, 80, 22, 81, 44, 67], [24, 103, -11, 105, -32, 80], [-40, 67]],
    openMouth: true,
    details: [[[-29, 77], [-4, 89, 26, 78]], [[-12, 112], [8, 116, 25, 107]], [[-52, 53], [-63, 55, -59, 65]], [[52, 51], [61, 53, 59, 61]]],
  },
];

function memoryPath(ctx, points, fill = null, width = 2.5) {
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (const point of points.slice(1)) {
    if (point.length === 6) ctx.bezierCurveTo(...point);
    else if (point.length === 4) ctx.quadraticCurveTo(...point);
    else ctx.lineTo(...point);
  }
  if (fill) {
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }
  ctx.lineWidth = width;
  ctx.stroke();
}

function memoryHeadshot(ctx, target) {
  const portrait = memoryPortraits[Number.isInteger(target) && target >= 0 && target < memoryPortraits.length ? target : 0];
  ctx.save();
  ctx.translate(360, 258);
  ctx.scale(1.08, 1.08);
  ctx.strokeStyle = memoryInk;
  memoryPath(ctx, [[-181, 221], [-178, 173, -118, 151, -53, 143], [0, 158, 54, 143], [119, 151, 179, 173, 181, 221], [181, 229], [-181, 229]], '#c3c6b1', 3);
  memoryPath(ctx, [[-43, 107], [-41, 134, -40, 149, -50, 157], [-28, 182, 25, 182, 50, 157], [38, 142, 42, 119, 43, 107]], memoryPaper, 3);
  memoryPath(ctx, [[-50, 150], [-9, 176], [-33, 193], [-69, 154]], '#dce0cb', 2);
  memoryPath(ctx, [[50, 150], [9, 176], [33, 193], [69, 154]], '#dce0cb', 2);
  memoryPath(ctx, [[0, 178], [0, 229]], null, 2);
  for (const y of [199, 218]) {
    ctx.fillStyle = memoryInk;
    ctx.beginPath();ctx.arc(9, y, 2.3, 0, Math.PI * 2);ctx.fill();
  }
  memoryPath(ctx, [[-127, 180], [-139, 201, -140, 228]], null, 1.5);
  memoryPath(ctx, [[127, 180], [139, 201, 140, 228]], null, 1.5);
  if (portrait.back) memoryPath(ctx, portrait.back, memoryInk, 3);
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.scale(side, 1);
    memoryPath(ctx, [[91, -15], [111, -36, 126, -17, 119, 8], [116, 32, 104, 43, 94, 34]], memoryPaper, 3);
    memoryPath(ctx, [[106, -6], [117, -18, 115, 10, 105, 16], [109, 22, 106, 25]], null, 1.8);
    ctx.restore();
  }
  memoryPath(ctx, portrait.face, memoryPaper, 3.2);
  for (const path of portrait.hair) memoryPath(ctx, path, memoryInk, 2.5);
  ctx.strokeStyle = '#a4ad93';
  for (const path of portrait.hairLines) memoryPath(ctx, path, null, 1.8);
  ctx.strokeStyle = memoryInk;
  for (const path of portrait.brows) memoryPath(ctx, path, memoryInk, 1.5);
  for (const path of portrait.eyes) memoryPath(ctx, path, '#faf7ed', 2.4);
  for (const [x, y, rx, ry] of portrait.pupils) {
    ctx.fillStyle = memoryInk;
    ctx.beginPath();ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);ctx.fill();
    ctx.fillStyle = '#faf7ed';
    ctx.beginPath();ctx.arc(x - 1.5, y - 2, 1.3, 0, Math.PI * 2);ctx.fill();
  }
  for (const path of portrait.nose) memoryPath(ctx, path, null, 2.4);
  memoryPath(ctx, portrait.mouth, portrait.openMouth ? '#faf7ed' : null, 2.8);
  ctx.strokeStyle = '#818971';
  for (const path of portrait.details) memoryPath(ctx, path, null, 1.6);
  if (portrait.glasses) {
    ctx.strokeStyle = memoryInk;
    ctx.lineWidth = 2.8;
    for (const x of [-47, 48]) {
      ctx.beginPath();ctx.ellipse(x, 1, 29, 25, 0, 0, Math.PI * 2);ctx.stroke();
    }
    memoryPath(ctx, [[-18, -2], [-1, -11, 19, -2]], null, 2.5);
    memoryPath(ctx, [[-77, -5], [-95, -13]], null, 2.5);
    memoryPath(ctx, [[78, -5], [95, -13]], null, 2.5);
  }
  ctx.restore();
}

function memoryLedger(ctx) {
  ctx.fillStyle = '#e0ddc9';
  ctx.beginPath();ctx.ellipse(365, 400, 193, 24, 0, 0, Math.PI * 2);ctx.fill();
  ctx.save();
  ctx.translate(328, 276);
  ctx.rotate(-.1);
  ctx.strokeStyle = memoryInk;
  memoryPath(ctx, [[-132, -111], [108, -111], [116, -103], [116, 117], [-132, 117]], '#b6bea4', 3);
  memoryPath(ctx, [[-122, -121], [105, -121], [105, 107], [-122, 107]], memoryPaper, 3);
  memoryPath(ctx, [[-97, -121], [-97, 107]], null, 2);
  ctx.strokeStyle = '#aab298';
  for (let y = -72; y <= 74; y += 29) memoryPath(ctx, [[-78, y], [81, y]], null, 1);
  for (const x of [-15, 42]) memoryPath(ctx, [[x, -82], [x, 85]], null, 1);
  ctx.strokeStyle = memoryInk;
  for (const y of [-84, -31, 22, 75]) {
    memoryPath(ctx, [[-132, y], [-114, y - 7, -108, y]], null, 2.5);
  }
  memoryPath(ctx, [[-73, -98], [-30, -98]], null, 3);
  ctx.restore();
  ctx.save();
  ctx.translate(461, 335);
  ctx.rotate(.12);
  ctx.strokeStyle = memoryInk;
  ctx.lineWidth = 3;
  ctx.fillStyle = '#b6bea4';
  ctx.beginPath();ctx.roundRect(-98, -68, 196, 141, 9);ctx.fill();ctx.stroke();
  ctx.fillStyle = '#eee9d9';
  ctx.beginPath();ctx.roundRect(-85, -55, 170, 115, 3);ctx.fill();ctx.stroke();
  for (let column = 0; column < 6; column++) {
    const x = -65 + column * 26;
    memoryPath(ctx, [[x, -55], [x, 60]], null, 1.8);
    for (const y of [-34, 13, 31, 49]) {
      ctx.fillStyle = y < 0 ? '#b6bea4' : '#cdd3bd';
      ctx.lineWidth = 2;
      ctx.beginPath();ctx.ellipse(x, y, 10, 6, 0, 0, Math.PI * 2);ctx.fill();ctx.stroke();
    }
  }
  ctx.fillStyle = memoryInk;
  ctx.fillRect(-85, -15, 170, 6);
  ctx.restore();
  ctx.save();
  ctx.translate(219, 422);
  ctx.rotate(-.22);
  ctx.strokeStyle = memoryInk;
  memoryPath(ctx, [[-60, -4], [46, -4], [63, 0], [46, 4], [-60, 4]], '#b6bea4', 2);
  memoryPath(ctx, [[46, -4], [46, 4]], null, 1.5);
  ctx.restore();
}

function memoryScene(ctx, phase, target) {
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.fillStyle = '#eee9d9';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#d4cfba';
  ctx.lineWidth = 1;
  for (const y of [48, 522]) {
    ctx.beginPath();ctx.moveTo(78, y);ctx.bezierCurveTo(235, y - 2, 485, y + 2, 642, y);ctx.stroke();
  }
  if (phase === 'memory_face') {
    memoryHeadshot(ctx, target);
  } else if (phase === 'memory_gap' || phase === 'memory_ready') {
    ctx.strokeStyle = '#8b957a';
    memoryPath(ctx, [[354, 280], [366, 280]], null, 2);
    memoryPath(ctx, [[360, 274], [360, 286]], null, 2);
  } else if (phase === 'idle' || phase === 'memory_level' || phase === 'complete') {
    memoryLedger(ctx);
  }
  ctx.restore();
  ctx.beginPath();
}

export function drawScene(canvas, phase, target = 0, directionTarget = null, task = 'identification', distractorCount = 0) {
  const ctx = canvas.getContext('2d', { alpha: false });
  const dual = task !== 'identification';
  ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
  if (task === 'working_memory') {
    memoryScene(ctx, phase, target);
    return;
  }
  background(ctx);
  if (dual) doorways(ctx);
  if (phase === 'stimulus') {
    if (task === 'selective_attention') clutter(ctx, distractorCount);
    (target === 0 ? bun : dough)(ctx, 360, 277, dual ? .65 : 1.25, true);
    if (dual) neighbor(ctx, directionTarget);
  } else if (phase === 'mask') {
    mask(ctx);
  } else if (phase === 'fixation') {
    fixation(ctx);
  } else if (phase === 'response' || phase === 'direction' || phase === 'paused') {
    ctx.fillStyle = '#b9bba4';ctx.beginPath();ctx.arc(360, 266, 6, 0, Math.PI * 2);ctx.fill();
  } else {
    ctx.strokeStyle = '#ab9870';ctx.lineWidth = 5;
    ctx.beginPath();ctx.ellipse(360, 346, 183, 50, 0, 0, Math.PI * 2);ctx.stroke();
    ctx.strokeStyle = '#c1b18b';ctx.lineWidth = 2;
    for (let x = 230; x < 500; x += 24) { ctx.beginPath();ctx.moveTo(x, 321);ctx.lineTo(x + 22, 366);ctx.stroke(); }
    bun(ctx, 306, 272, .84, false);
    dough(ctx, 450, 244, .62, false);
    ctx.fillStyle = '#6d735d';ctx.font = '22px "Microsoft YaHei", sans-serif';ctx.textAlign = 'center';
    ctx.fillText('案板备好，等您开张', 360, 465);
  }
}
