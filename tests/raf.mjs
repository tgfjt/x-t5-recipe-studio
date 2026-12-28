/**
 * テスト用の RAF を組み立てる。実際の写真は再配布できないので、色の分かっている面を、圧縮していないセンサーの記録として書く。
 * 並びは ExifTool の公開資料と、X-T30 の RAF の構造に合わせている
 */

/** X-Trans の 6×6 の並び（0 = R、1 = G、2 = B） */
const FILTER = ["102021", "201010", "010112", "120201", "021010", "101012"].map((row) => row.split("").map(Number));
const BLACK = 1024;
const WHITE = 65_535;

/**
 * paint は、(x, y) に届く光の [R, G, B]（G の上限を 1 とする）。
 * auto と shot は、AUTO と撮影時のホワイトバランスの倍率 [R, B]。センサーには、AUTO の倍率で割った値が記録される
 */
export function makeRaf({ model, width, height, paint, jpeg: photo, auto, shot = auto }) {
  const jpeg = withExif(photo, model);
  const head = Buffer.alloc(0x94);
  head.write("FUJIFILMCCD-RAW 0201FF159502", "latin1");
  head.write(model, 0x1c, "latin1");
  head.write("0201", 0x3c, "latin1");

  const records = Buffer.concat([
    record(0x1_00, height, width),
    record(0x1_10, 0, 0),
    record(0x1_11, height, width),
    // 後ろから 1 つずつ書いてある
    entry(0x1_31, Buffer.from(FILTER.flat().toReversed())),
  ]);
  const count = Buffer.alloc(4);
  count.writeUInt32BE(4);
  const info = Buffer.concat([count, records]);

  const pixels = Buffer.alloc(width * height * 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = FILTER[y % 6][x % 6];
      const light = paint(x / width, y / height)[color] / [auto[0], 1, auto[1]][color];
      pixels.writeUInt16LE(Math.round(BLACK + Math.min(1, light) * (WHITE - BLACK)), (y * width + x) * 2);
    }
  }
  const sensor = tiff(width, height, pixels, auto, shot);

  const places = [0x94, jpeg.length, 0x94 + jpeg.length, info.length, 0x94 + jpeg.length + info.length, sensor.length];
  places.forEach((value, i) => head.writeUInt32BE(value, 0x54 + i * 4));
  return Buffer.concat([head, jpeg, info, sensor]);
}

/** LibRaw は、メーカー名をカメラの JPEG の Exif から読む */
function withExif(jpeg, model) {
  const words = ["FUJIFILM", model].map((word) => Buffer.from(`${word}\0`, "latin1"));
  const at = 8 + 2 + words.length * 12 + 4;
  const ifd = Buffer.alloc(at);
  ifd.write("II*\0", "latin1");
  ifd.writeUInt32LE(8, 4);
  ifd.writeUInt16LE(words.length, 8);
  words.forEach((word, i) => {
    const from = 10 + i * 12;
    ifd.writeUInt16LE(0x1_0f + i, from);
    ifd.writeUInt16LE(2, from + 2);
    ifd.writeUInt32LE(word.length, from + 4);
    // 4 バイトに収まる値は、その場に書く決まり
    if (word.length <= 4) {
      word.copy(ifd, from + 8);
    } else {
      ifd.writeUInt32LE(at + (i === 0 ? 0 : words[0].length), from + 8);
    }
  });
  const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), ifd, ...words]);
  const mark = Buffer.from([0xff, 0xe1, 0, 0]);
  mark.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), mark, body, jpeg.subarray(2)]);
}

function entry(tag, body) {
  const head = Buffer.alloc(4);
  head.writeUInt16BE(tag);
  head.writeUInt16BE(body.length, 2);
  return Buffer.concat([head, body]);
}

function record(tag, ...values) {
  const body = Buffer.alloc(values.length * 2);
  values.forEach((value, i) => body.writeUInt16BE(value, i * 2));
  return entry(tag, body);
}

/** センサーの記録。TIFF の中の、富士フイルムの番号の表に書かれている */
function tiff(width, height, pixels, auto, shot) {
  const START = 1024;
  const head = Buffer.alloc(START);
  head.write("II*\0", "latin1");
  head.writeUInt32LE(8, 4);
  const LONG = 4;
  const levels = ([r, b]) => [1000, Math.round(r * 1000), Math.round(b * 1000)];
  let free = 512;
  const table = (at, rows) => {
    head.writeUInt16LE(rows.length, at);
    rows.forEach(([tag, type, values], i) => {
      const from = at + 2 + i * 12;
      head.writeUInt16LE(tag, from);
      head.writeUInt16LE(type, from + 2);
      head.writeUInt32LE(values.length, from + 4);
      if (values.length === 1) {
        head.writeUInt32LE(values[0], from + 8);
        return;
      }
      head.writeUInt32LE(free, from + 8);
      for (const value of values) {
        head.writeUInt32LE(value, free);
        free += 4;
      }
    });
  };
  table(8, [[0xf0_00, 13, [26]]]);
  table(26, [
    [0xf0_01, LONG, [width]],
    [0xf0_02, LONG, [height]],
    [0xf0_03, LONG, [16]],
    [0xf0_07, LONG, [START]],
    [0xf0_08, LONG, [pixels.length]],
    [0xf0_0a, LONG, Array.from({ length: 36 }, () => BLACK)],
    [0xf0_0d, LONG, levels(auto)],
    [0xf0_0e, LONG, levels(shot)],
  ]);
  return Buffer.concat([head, pixels]);
}
