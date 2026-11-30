const test = require("node:test");
const assert = require("node:assert/strict");
const Search = require("./search.js");
const Preprocess = require("./clip_preprocess.js");

function pack(vectors, scale) {
  scale = scale || 100;
  const dim = vectors[0].length;
  const data = new Int8Array(vectors.length * dim);
  for (let i = 0; i < vectors.length; i++) {
    for (let d = 0; d < dim; d++) {
      data[i * dim + d] = Math.max(-127, Math.min(127, Math.round(vectors[i][d] * scale)));
    }
  }
  return { data: data, dim: dim, scale: scale, dtype: "int8" };
}

function rec(id, extra) {
  return Object.assign({
    id: id,
    region: "EU",
    number: id,
    title: id,
    holder: "",
    date: "2024-01-01",
    classification: "",
    status: "",
  }, extra || {});
}

function idsOf(rows) {
  return rows.map(function (row) { return row.id; });
}

test("single query keeps cosine order when soft rerank is off", function () {
  const built = pack([[0.2, 0], [0.9, 0], [0.5, 0]]);
  const rows = Search.searchInt8({
    data: built.data,
    dim: built.dim,
    scale: built.scale,
    records: [rec("low"), rec("high"), rec("mid")],
    query: [1, 0],
    softClass: false,
    topK: 3,
  });
  assert.deepEqual(idsOf(rows), ["high", "mid", "low"]);
  assert.ok(Math.abs(rows[0].score - 0.9) < 1e-9);
});

test("original and line-art channels reward agreement without dropping a much stronger view", function () {
  const built = pack([
    [0.8, 0.8],
    [0.85, 0.05],
    [0.95, 0.05],
  ]);
  const rows = Search.searchInt8({
    data: built.data,
    dim: built.dim,
    scale: built.scale,
    records: [rec("agree"), rec("one-view"), rec("strong")],
    queryGroups: [[[1, 0], [0, 1]]],
    softClass: false,
    topK: 3,
  });
  assert.deepEqual(idsOf(rows), ["strong", "agree", "one-view"]);
  assert.ok(rows[1].score > rows[2].score);
  assert.ok(rows[1].score < 0.85 + 0.08 * 0.85);
});

test("several query images aggregate by max so one matching view is not diluted", function () {
  const built = pack([
    [0.95, 0.1],
    [0.6, 0.6],
  ]);
  const rows = Search.searchInt8({
    data: built.data,
    dim: built.dim,
    scale: built.scale,
    records: [rec("front"), rec("average")],
    queryGroups: [[[1, 0]], [[0, 1]]],
    softClass: false,
    topK: 2,
  });
  assert.deepEqual(idsOf(rows), ["front", "average"]);
  assert.ok(Math.abs(rows[0].score - 0.95) < 1e-9);
  assert.ok(Math.abs(rows[1].score - 0.6) < 1e-9);
});

test("soft class boost lifts a near neighbor of the dominant Locarno subclass", function () {
  const vectors = [
    [0.9, 0],
    [0.71, 0],
    [0.7, 0],
    [0.5, 0],
    [0.4, 0],
  ];
  const records = [
    rec("mug-a", { classification: "Locarno 07.01" }),
    rec("lamp", { classification: "Locarno 26.05" }),
    rec("mug-b", { classification: "Locarno 07.01" }),
    rec("mug-c", { classification: "Locarno 07.01" }),
    rec("mug-d", { classification: "Locarno 07.01" }),
  ];
  const built = pack(vectors);
  const rows = Search.searchInt8({
    data: built.data,
    dim: built.dim,
    scale: built.scale,
    records: records,
    query: [1, 0],
    softClass: true,
    topK: 5,
  });
  assert.deepEqual(idsOf(rows), ["mug-a", "mug-b", "lamp", "mug-c", "mug-d"]);
  assert.ok(rows[1].score < rows[2].score);
});

test("hard classification filter still excludes other classes", function () {
  const built = pack([[0.9, 0], [0.8, 0]]);
  const rows = Search.searchInt8({
    data: built.data,
    dim: built.dim,
    scale: built.scale,
    records: [
      rec("mug", { classification: "Locarno 07.01" }),
      rec("lamp", { classification: "Locarno 26.05" }),
    ],
    query: [1, 0],
    classification: "26.05",
    softClass: true,
    withTotal: true,
    topK: 5,
  });
  assert.deepEqual(idsOf(rows.rows), ["lamp"]);
  assert.equal(rows.total, 1);
});

test("US D-class heading crosswalk boosts the same Locarno class but not a hard filter", function () {
  const vectors = [];
  const records = [];
  for (let i = 0; i < 5; i++) {
    vectors.push([0.9 - i * 0.01, 0]);
    records.push(rec("us-" + i, { region: "US", classification: "D7/637", date: "2026-09-08", filing_date: "2025-05-30" }));
  }
  vectors.push([0.8, 0], [0.79, 0]);
  records.push(
    rec("other", { classification: "Locarno 02.02" }),
    rec("household", { classification: "Locarno 07.06" })
  );
  const built = pack(vectors);
  const rows = Search.searchInt8({
    data: built.data,
    dim: built.dim,
    scale: built.scale,
    records: records,
    query: [1, 0],
    softClass: true,
    topK: 7,
  });
  const order = idsOf(rows);
  assert.ok(order.indexOf("household") < order.indexOf("other"));
  assert.ok(rows[order.indexOf("household")].score < rows[order.indexOf("other")].score);
});

test("title keywords boost matches and can filter when asked", function () {
  const built = pack([[0.7, 0], [0.72, 0], [0.7, 0]]);
  const records = [
    rec("plain", { title: "Chair", classification: "Locarno 06.01" }),
    rec("near", { title: "Stool", classification: "Locarno 06.01" }),
    rec("mug", { title: "Travel mug", classification: "Locarno 06.01" }),
  ];
  const boosted = Search.searchInt8({
    data: built.data,
    dim: built.dim,
    scale: built.scale,
    records: records,
    query: [1, 0],
    keywords: "Mug",
    keywordMode: "boost",
    softClass: false,
    topK: 3,
  });
  assert.equal(boosted[0].id, "mug");
  const filtered = Search.searchInt8({
    data: built.data,
    dim: built.dim,
    scale: built.scale,
    records: records,
    query: [1, 0],
    keywords: "mug",
    keywordMode: "filter",
    softClass: false,
    withTotal: true,
    topK: 3,
  });
  assert.deepEqual(idsOf(filtered.rows), ["mug"]);
  assert.equal(filtered.total, 1);
});

test("same design keeps the best image and copies filing date from another view", function () {
  const built = pack([[0.9, 0], [0.4, 0]]);
  const rows = Search.searchInt8({
    data: built.data,
    dim: built.dim,
    scale: built.scale,
    records: [
      rec("US-1", { region: "US", classification: "D7/359", date: "2026-09-08", title: "Blender" }),
      rec("US-1", { region: "US", classification: "D7/359", date: "2026-09-08", filing_date: "2025-05-30", title: "Blender" }),
    ],
    query: [1, 0],
    softClass: false,
    withTotal: true,
    topK: 3,
  });
  assert.equal(rows.total, 1);
  assert.equal(rows.rows[0].filing_date, "2025-05-30");
  assert.equal(rows.rows[0].score, 0.9);
});

test("record dates prefer filing, then registration, then publication text", function () {
  const us = { region: "US", filing_date: "2025-05-30", date: "2026-09-08" };
  const eu = { region: "EU", date: "2026-11-02", publications: "2026-11-05 2026/210 A.1" };
  assert.equal(Search.recordDate(us, "filing"), "2025-05-30");
  assert.equal(Search.recordDate(us, "registration"), "2026-09-08");
  assert.equal(Search.recordDate(us, "publication"), "");
  assert.equal(Search.recordDate(eu, "filing"), "2026-11-02");
  assert.equal(Search.recordDate(eu, "publication"), "2026-11-05");
});

test("date sort keeps undated rows and places them last in both directions", function () {
  const rows = [
    { id: "mid", score: 0.9, region: "US", filing_date: "2024-02-01", date: "2024-06-01" },
    { id: "none", score: 0.95, region: "US", date: "" },
    { id: "new", score: 0.2, region: "EU", date: "2026-01-01", publications: "2026-01-09 2026/004 A.1" },
    { id: "old", score: 0.8, region: "EU", date: "2020-03-01" },
  ];
  assert.deepEqual(idsOf(Search.sortResultRows(rows, "filing", "desc")), ["new", "mid", "old", "none"]);
  assert.deepEqual(idsOf(Search.sortResultRows(rows, "filing", "asc")), ["old", "mid", "new", "none"]);
  assert.deepEqual(idsOf(Search.sortResultRows(rows, "publication", "desc")), ["new", "none", "mid", "old"]);
  assert.equal(Search.sortResultRows(rows, "registration", "desc").length, 4);
});

test("result cards show the requested date column", function () {
  const html = Search.cardsHtml([
    { id: "a", region: "EU", number: "1", title: "Mugs", score: 0.5, classification: "Locarno 07.01", date: "2026-11-02" },
    { id: "b", region: "US", number: "2", title: "Lamp", score: 0.4, classification: "D26/24", date: "" },
  ], { dateKind: "filing" });
  assert.match(html, /申请日 2026-11-02/);
  assert.match(html, /申请日 无日期/);
  const registered = Search.cardsHtml([
    { id: "c", region: "US", number: "3", title: "Cup", score: 0.4, filing_date: "2025-01-01", date: "2026-02-02", classification: "D7/1" },
  ], { dateKind: "registration" });
  assert.match(registered, /注册日 2026-02-02/);
});

test("official detail proxy url is unchanged", function () {
  assert.equal(
    Search.officialProxyUrl("https://euipo-design.netlify.app/euipo-design/", "015157835-0016"),
    "https://euipo-design.netlify.app/euipo-design/015157835-0016"
  );
  assert.equal(Search.officialProxyUrl("https://euipo-design.netlify.app/euipo-design", "015157835-0016"),
    "https://euipo-design.netlify.app/euipo-design/015157835-0016");
});

test("line art keeps a horizontal contour and does not rotate or fill the page", function () {
  const width = 32;
  const height = 32;
  const src = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    src[i * 4] = 255;
    src[i * 4 + 1] = 255;
    src[i * 4 + 2] = 255;
    src[i * 4 + 3] = 255;
  }
  for (let x = 4; x < 28; x++) {
    const i = (16 * width + x) * 4;
    src[i] = 0;
    src[i + 1] = 0;
    src[i + 2] = 0;
  }
  const before = src[0];
  const art = Preprocess.lineArtRGBA(src, width, height);
  assert.equal(src[0], before);
  assert.equal(art.width, width);
  assert.equal(art.height, height);
  function darkInRow(y) {
    let n = 0;
    for (let x = 0; x < width; x++) {
      if (art.data[(y * width + x) * 4] < 40) n += 1;
    }
    return n;
  }
  assert.ok(darkInRow(16) > 8);
  assert.equal(darkInRow(0), 0);
  assert.equal(darkInRow(31), 0);
  let dark = 0;
  for (let i = 0; i < width * height; i++) if (art.data[i * 4] < 40) dark += 1;
  assert.ok(dark < width * height * 0.35);
});

test("line art downscales the long edge without swapping orientation", function () {
  const width = 1000;
  const height = 20;
  const src = new Uint8ClampedArray(width * height * 4);
  src.fill(255);
  const art = Preprocess.lineArtRGBA(src, width, height);
  assert.ok(art.width <= 768);
  assert.ok(art.width > art.height);
});
