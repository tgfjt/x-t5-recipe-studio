import { SIMS } from "../recipe/settings.ts";
import type { Sim } from "../recipe/settings.ts";
import { fromHalf, halfTable } from "../photo/pixels.ts";
import type { FinishedPixels, Pixels, RawPixels } from "../photo/pixels.ts";
import { GRID, filmTable } from "./film.ts";
import type { Film, FilmTables } from "./film.ts";
import type { Look } from "./look.ts";
import { DEVELOP, UNDEVELOP, VERTEX } from "./shaders.ts";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 出来上がった画像を、そのまま出す。original は読みこんだ写真、byCamera はつないだカメラで現像した画像 */
export type Finished = "original" | "byCamera";

/** 描画先の画素で表した、写真を置く四角と、そのうち描く範囲 */
export interface Band {
  clip: Rect;
  photo: Rect;
  look: Look | Finished;
}

export interface Histogram {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
}

export interface Photo {
  readonly width: number;
  readonly height: number;
  texture: WebGLTexture;
  base: WebGLTexture;
  original: WebGLTexture | null;
  byCamera: WebGLTexture | null;
}

const BASE = 96;
const NOISE = 512;
/** 粒の丸み（粒の画像の画素） */
const GRAIN_BLUR = 1.1;

function must<T>(value: T | null, what: string): T {
  if (value === null) {
    throw new Error(`WebGL2: ${what}`);
  }
  return value;
}

/** レシピを写真に当てて canvas に描く。画面には依存しない */
export class Developer {
  readonly canvas: HTMLCanvasElement;
  readonly #gl: WebGL2RenderingContext;
  readonly #tables: FilmTables;
  readonly #inverseTable: Uint16Array;
  readonly #develop: WebGLProgram;
  readonly #at = new Map<string, WebGLUniformLocation | null>();
  readonly #films = new Map<Sim, WebGLTexture>();
  readonly #grain: WebGLTexture;
  readonly #empty: WebGLVertexArrayObject;
  readonly #inverses = new Map<Sim, WebGLTexture>();

  constructor(canvas: HTMLCanvasElement, { tables, inverse }: Film) {
    this.canvas = canvas;
    this.#tables = tables;
    this.#inverseTable = inverse;
    this.#gl = must(
      canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: false,
        powerPreference: "high-performance",
      }),
      "unavailable",
    );
    const gl = this.#gl;
    if (!gl.getExtension("EXT_color_buffer_float")) {
      throw new Error("WebGL2: float targets unavailable");
    }
    this.#develop = this.#program(DEVELOP);
    this.#empty = gl.createVertexArray();
    this.#grain = this.#noise();
    gl.useProgram(this.#develop);
    for (const [unit, name] of ["u_photo", "u_base", "u_grain", "u_film"].entries()) {
      gl.uniform1i(this.#uniform(name), unit);
    }
  }

  get lost(): boolean {
    return this.#gl.isContextLost();
  }

  #program(fragment: string): WebGLProgram {
    const gl = this.#gl;
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = must(gl.createShader(type), "shader");
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        throw new Error(`WebGL2: ${gl.getShaderInfoLog(shader) ?? "compile"}`);
      }
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`WebGL2: ${gl.getProgramInfoLog(program) ?? "link"}`);
    }
    return program;
  }

  #uniform(name: string): WebGLUniformLocation | null {
    let location = this.#at.get(name);
    if (location === undefined) {
      location = this.#gl.getUniformLocation(this.#develop, name);
      this.#at.set(name, location);
    }
    return location;
  }

  #texture(target: number, min: number, mag: number, wrap: number): WebGLTexture {
    const gl = this.#gl;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(target, texture);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, mag);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrap);
    gl.texParameteri(target, gl.TEXTURE_WRAP_R, wrap);
    return texture;
  }

  #cube(values: Uint16Array): WebGLTexture {
    const gl = this.#gl;
    const texture = this.#texture(gl.TEXTURE_3D, gl.LINEAR, gl.LINEAR, gl.CLAMP_TO_EDGE);
    const data = new Float32Array(GRID ** 3 * 4);
    for (let from = 0, to = 0; from < values.length; from += 3, to += 4) {
      data[to] = (values[from] ?? 0) / 65_535;
      data[to + 1] = (values[from + 1] ?? 0) / 65_535;
      data[to + 2] = (values[from + 2] ?? 0) / 65_535;
      data[to + 3] = 1;
    }
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, GRID, GRID, GRID, 0, gl.RGBA, gl.FLOAT, data);
    return texture;
  }

  #film(index: number): WebGLTexture {
    const sim = SIMS[index] ?? "provia";
    let texture = this.#films.get(sim);
    if (!texture) {
      texture = this.#cube(filmTable(this.#tables, index));
      this.#films.set(sim, texture);
    }
    return texture;
  }

  /** 粒状のもと。縮めると粒がならされて薄くなるよう、縮小版も持たせる */
  #noise(): WebGLTexture {
    const gl = this.#gl;
    const texture = this.#texture(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR, gl.REPEAT);
    let seed = 20_261_227;
    const random = () => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return seed / 2 ** 32;
    };
    const white = Float32Array.from({ length: NOISE * NOISE }, () => random() + random() + random() - 1.5);
    // 1 粒を何画素かに分けておく。引きのばして描いても、画素の格子が見えない
    const weights = [-3, -2, -1, 0, 1, 2, 3].map((d) => [d, Math.exp(-(d * d) / (2 * GRAIN_BLUR ** 2))] as const);
    const energy = Math.sqrt(weights.reduce((sum, [, weight]) => sum + weight * weight, 0));
    const blur = (from: Float32Array, stepX: number, stepY: number) =>
      from.map((_, i) => {
        const x = i % NOISE;
        const y = (i - x) / NOISE;
        let sum = 0;
        for (const [d, weight] of weights) {
          sum += weight * (from[((y + d * stepY + NOISE) % NOISE) * NOISE + ((x + d * stepX + NOISE) % NOISE)] ?? 0);
        }
        return sum / energy;
      });
    const data = Uint8Array.from(blur(blur(white, 1, 0), 0, 1), (value) =>
      Math.round(Math.min(1, Math.max(0, 0.5 + value * 0.33)) * 255),
    );
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, NOISE, NOISE, 0, gl.RED, gl.UNSIGNED_BYTE, data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.generateMipmap(gl.TEXTURE_2D);
    return texture;
  }

  add(pixels: Pixels, original: ImageBitmap | null = null): Photo {
    const gl = this.#gl;
    const { width, height } = pixels;
    const texture = this.#texture(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR, gl.CLAMP_TO_EDGE);
    let small: RawPixels;
    if (pixels.kind === "camera") {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, pixels.data);
      gl.generateMipmap(gl.TEXTURE_2D);
      small = pixels;
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
      small = this.#undevelop(pixels, texture);
    }
    const first = original ?? (pixels.kind === "finished" ? pixels.image : null);
    return {
      width,
      height,
      texture,
      base: this.#base(small),
      original: first ? this.#picture(first) : null,
      byCamera: null,
    };
  }

  /** つないだカメラで現像した画像を、比べる相手として持たせる。元の写真は置きかえない */
  setByCamera(photo: Photo, image: ImageBitmap): void {
    this.#gl.deleteTexture(photo.byCamera);
    photo.byCamera = this.#picture(image);
  }

  #picture(image: ImageBitmap): WebGLTexture {
    const gl = this.#gl;
    const texture = this.#texture(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    return texture;
  }

  /** 出来上がった画像をカメラRGBへ戻して texture に入れ、縮めた写しを返す */
  #undevelop({ image, width, height, film }: FinishedPixels, texture: WebGLTexture): RawPixels {
    const gl = this.#gl;
    const { sim, inverse: table } = film ?? { sim: "provia" as const, inverse: this.#inverseTable };
    let inverse = this.#inverses.get(sim);
    if (!inverse) {
      inverse = this.#cube(table);
      this.#inverses.set(sim, inverse);
    }
    const program = this.#program(UNDEVELOP);
    const picture = this.#picture(image);
    const target = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.useProgram(program);
    gl.bindVertexArray(this.#empty);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, picture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, inverse);
    const forward = this.#film(SIMS.indexOf(sim));
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_3D, forward);
    gl.uniform1i(gl.getUniformLocation(program, "u_photo"), 0);
    gl.uniform1i(gl.getUniformLocation(program, "u_inverse"), 1);
    gl.uniform1i(gl.getUniformLocation(program, "u_film"), 3);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, null);
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    // 明瞭度の下地には、長辺 256 ほどの縮小版で足りる
    const level = Math.max(0, Math.ceil(Math.log2(Math.max(width, height) / 256)));
    const w = Math.max(1, width >> level);
    const h = Math.max(1, height >> level);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, level);
    const data = new Uint16Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.HALF_FLOAT, data);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(target);
    gl.deleteTexture(picture);
    gl.deleteProgram(program);
    gl.useProgram(this.#develop);
    return { kind: "camera", width: w, height: h, data };
  }

  /** まわりの明るさ（log2）。明瞭度は、これとの差を強めたり弱めたりする */
  #base(source: RawPixels): WebGLTexture {
    const gl = this.#gl;
    const ratio = Math.min(1, BASE / Math.max(source.width, source.height));
    const width = Math.max(1, Math.round(source.width * ratio));
    const height = Math.max(1, Math.round(source.height * ratio));
    let from = new Float32Array(width * height);
    const table = halfTable();
    const taps = 6;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let sum = 0;
        for (let v = 0; v < taps; v++) {
          for (let u = 0; u < taps; u++) {
            const sx = Math.min(source.width - 1, Math.floor(((x + (u + 0.5) / taps) * source.width) / width));
            const sy = Math.min(source.height - 1, Math.floor(((y + (v + 0.5) / taps) * source.height) / height));
            const at = (sy * source.width + sx) * 4;
            sum +=
              0.25 * (table[source.data[at] ?? 0] ?? fromHalf(0)) +
              0.6 * (table[source.data[at + 1] ?? 0] ?? 0) +
              0.15 * (table[source.data[at + 2] ?? 0] ?? 0);
          }
        }
        from[y * width + x] = Math.log2(Math.max(sum / taps ** 2, 0.0005));
      }
    }
    const radius = 3;
    for (const [dx, dy] of [
      [1, 0],
      [0, 1],
      [1, 0],
      [0, 1],
    ] as const) {
      const to = new Float32Array(from.length);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          let sum = 0;
          for (let k = -radius; k <= radius; k++) {
            const sx = Math.min(width - 1, Math.max(0, x + k * dx));
            const sy = Math.min(height - 1, Math.max(0, y + k * dy));
            sum += from[sy * width + sx] ?? 0;
          }
          to[y * width + x] = sum / (radius * 2 + 1);
        }
      }
      from = to;
    }
    const texture = this.#texture(gl.TEXTURE_2D, gl.LINEAR, gl.LINEAR, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, width, height, 0, gl.RED, gl.FLOAT, from);
    return texture;
  }

  remove(photo: Photo): void {
    const gl = this.#gl;
    gl.deleteTexture(photo.texture);
    gl.deleteTexture(photo.base);
    gl.deleteTexture(photo.original);
    gl.deleteTexture(photo.byCamera);
  }

  resize(width: number, height: number): void {
    if (this.canvas.width !== width) {
      this.canvas.width = width;
    }
    if (this.canvas.height !== height) {
      this.canvas.height = height;
    }
  }

  clear([r, g, b]: readonly [number, number, number]): void {
    const gl = this.#gl;
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(r, g, b, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  fill({ x, y, width, height }: Rect, [r, g, b]: readonly [number, number, number]): void {
    const gl = this.#gl;
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(Math.round(x), Math.round(this.canvas.height - y - height), Math.round(width), Math.round(height));
    gl.clearColor(r, g, b, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.SCISSOR_TEST);
  }

  draw(photo: Photo, bands: ReadonlyArray<Band>): void {
    this.#paint(photo, bands, this.canvas.width, this.canvas.height);
  }

  #paint(photo: Photo, bands: ReadonlyArray<Band>, width: number, height: number): void {
    const gl = this.#gl;
    gl.useProgram(this.#develop);
    gl.bindVertexArray(this.#empty);
    gl.viewport(0, 0, width, height);
    gl.enable(gl.SCISSOR_TEST);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, photo.base);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.#grain);
    gl.uniform1f(this.#uniform("u_height"), height);
    for (const { clip, photo: at, look } of bands) {
      const left = Math.max(0, Math.round(Math.max(clip.x, at.x)));
      const right = Math.min(width, Math.round(Math.min(clip.x + clip.width, at.x + at.width)));
      const top = Math.max(0, Math.round(Math.max(clip.y, at.y)));
      const bottom = Math.min(height, Math.round(Math.min(clip.y + clip.height, at.y + at.height)));
      if (right <= left || bottom <= top) {
        continue;
      }
      gl.scissor(left, height - bottom, right - left, bottom - top);
      gl.activeTexture(gl.TEXTURE0);
      const finished = typeof look === "string" ? photo[look] : null;
      gl.bindTexture(gl.TEXTURE_2D, finished ?? photo.texture);
      gl.uniform2f(this.#uniform("u_origin"), at.x, at.y);
      gl.uniform2f(this.#uniform("u_inverse"), 1 / at.width, 1 / at.height);
      gl.uniform2f(this.#uniform("u_size"), photo.width, photo.height);
      gl.uniform1i(this.#uniform("u_original"), finished ? 1 : 0);
      if (typeof look !== "string") {
        this.#look(look);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.SCISSOR_TEST);
  }

  #look(look: Look): void {
    const gl = this.#gl;
    const film = this.#film(look.film);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_3D, film);
    gl.uniform3f(this.#uniform("u_gain"), ...look.gain);
    gl.uniform2f(this.#uniform("u_range"), ...look.range);
    gl.uniform2f(this.#uniform("u_tone"), ...look.tone);
    gl.uniform1f(this.#uniform("u_lift"), look.lift);
    gl.uniform1f(this.#uniform("u_saturation"), look.saturation);
    gl.uniform2f(this.#uniform("u_chrome"), ...look.chrome);
    gl.uniform1f(this.#uniform("u_clarity"), look.clarity);
    gl.uniform1f(this.#uniform("u_sharpness"), look.sharpness);
    gl.uniform2f(this.#uniform("u_grainLook"), ...look.grain);
    gl.uniform1i(this.#uniform("u_mono"), look.mono ? 1 : 0);
    gl.uniform3f(this.#uniform("u_tint"), ...look.tint);
  }

  /** 縮めて描き、画素を読む。並びは下の行から */
  #measure(photo: Photo, look: Look | Finished, width: number): { pixels: Uint8Array; height: number } {
    const gl = this.#gl;
    const height = Math.max(1, Math.round((width * photo.height) / photo.width));
    const target = gl.createFramebuffer();
    const buffer = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, buffer);
    const whole = { x: 0, y: 0, width, height };
    this.#paint(photo, [{ clip: whole, photo: whole, look }], width, height);
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(target);
    gl.deleteRenderbuffer(buffer);
    return { pixels, height };
  }

  histogram(photo: Photo, look: Look | Finished): Histogram {
    const { pixels } = this.#measure(photo, look, 240);
    const result = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256) };
    for (let at = 0; at < pixels.length; at += 4) {
      result.r[pixels[at] ?? 0]++;
      result.g[pixels[at + 1] ?? 0]++;
      result.b[pixels[at + 2] ?? 0]++;
    }
    return result;
  }

  /**
   * 写真の中で、差の見えやすい場所。左上を (0, 0)、右下を (1, 1) とする。
   * 細部の差はピントが合った細かい模様で、粒の差は模様の少ない中間の明るさで見える
   */
  closeUp(photo: Photo, look: Look, wanted: "detail" | "plain"): [number, number] {
    const width = Math.min(1500, photo.width);
    const { pixels, height } = this.#measure(photo, look, width);
    const across = 24;
    const down = Math.max(1, Math.round((across * height) / width));
    const energy = new Float64Array(across * down);
    const light = new Float64Array(across * down);
    const green = (x: number, y: number) => pixels[(y * width + x) * 4 + 1] ?? 0;
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const edge = 4 * green(x, y) - green(x - 1, y) - green(x + 1, y) - green(x, y - 1) - green(x, y + 1);
        const tile = Math.floor((y * down) / height) * across + Math.floor((x * across) / width);
        // 白や黒につぶれた場所の強い縁 1 本より、細かい模様が続く場所を選ぶ
        const fine = Math.min(40, Math.abs(edge));
        energy[tile] = (energy[tile] ?? 0) + fine;
        light[tile] = (light[tile] ?? 0) + green(x, y);
      }
    }
    const area = (width * height) / (across * down);
    /** まわりの 8 マスも含めた平均 */
    const around = (list: Float64Array, row: number, column: number) => {
      let sum = 0;
      for (let y = row - 1; y <= row + 1; y++) {
        for (let x = column - 1; x <= column + 1; x++) {
          sum += list[y * across + x] ?? 0;
        }
      }
      return sum / 9 / area;
    };
    let best = -Infinity;
    let at: [number, number] = [0.5, 0.5];
    for (let row = 1; row < down - 1; row++) {
      for (let column = 1; column < across - 1; column++) {
        const value =
          wanted === "detail"
            ? (energy[row * across + column] ?? 0)
            : -around(energy, row, column) - Math.abs(around(light, row, column) - 120) / 8;
        if (value > best) {
          best = value;
          at = [(column + 0.5) / across, 1 - (row + 0.5) / down];
        }
      }
    }
    return at;
  }

  dispose(): void {
    this.#gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
