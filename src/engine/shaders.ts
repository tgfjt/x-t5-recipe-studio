export const VERTEX = /* glsl */ `#version 300 es
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0;
  gl_Position = vec4(corner, 0.0, 1.0);
}`;

/** レシピを当てて描く。写真はホワイトバランス済みのカメラRGB（リニア、1.0 が DR100% の白とび） */
export const DEVELOP = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D u_photo;
uniform sampler2D u_base;
uniform sampler2D u_grain;
uniform sampler3D u_film;
uniform vec2 u_origin;      // 写真の左上（描画先の画素、上が原点）
uniform vec2 u_inverse;     // 描画先の1画素が写真に占める割合
uniform float u_height;     // 描画先の高さ
uniform vec2 u_size;        // 写真の画素数
uniform vec3 u_gain;
uniform vec2 u_range;       // x: 圧縮のはじまり, y: 1.0 に収める明るさ
uniform vec2 u_tone;        // ハイライト、シャドウの指数
uniform float u_lift;
uniform float u_saturation;
uniform vec2 u_chrome;      // カラークローム、ブルー
uniform float u_clarity;
uniform float u_sharpness;
uniform vec2 u_grainLook;   // 強さ、粒の大きさ（カメラの画素）
uniform bool u_mono;
uniform vec3 u_tint;        // モノクロの色みを付ける指数
uniform bool u_original;    // 画像ファイルの色をそのまま見せる
out vec4 color;

const vec3 LUMA = vec3(0.25, 0.60, 0.15);
const vec3 DISPLAY_LUMA = vec3(0.2126, 0.7152, 0.0722);

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

vec3 film(vec3 x) {
  vec3 at = pow(clamp(x, 0.0, 1.0), vec3(1.0 / 2.2));
  return texture(u_film, at * (32.0 / 33.0) + 0.5 / 33.0).rgb;
}

// 傾き 1 ではじまり、x = limit で 1 に着く肩
float shoulder(float x, float start, float limit) {
  if (x <= start) return x;
  // DR100% では圧縮しない。下の割り算の分母が 0 になり、結果が GPU によって変わる
  if (start >= 1.0) return min(x, 1.0);
  float slope = (limit - start) / (1.0 - start);
  float u = min((x - start) / (limit - start), 1.0);
  return start + (1.0 - start) * slope * u / (1.0 + (slope - 1.0) * u);
}

float tone(float y) {
  if (y > 0.5) {
    float u = (y - 0.5) * 2.0;
    return 0.5 + 0.5 * mix(u, 1.0 - pow(max(1.0 - u, 0.0), u_tone.x), smoothstep(0.0, 0.5, u));
  }
  float v = 1.0 - y * 2.0;
  float curved = 1.0 - pow(max(1.0 - v, 0.0), u_tone.y);
  return 0.5 - 0.5 * mix(v, curved, smoothstep(0.0, 0.5, v));
}

void main() {
  vec2 at = vec2(gl_FragCoord.x, u_height - gl_FragCoord.y);
  vec2 uv = (at - u_origin) * u_inverse;
  vec2 texel = 1.0 / u_size;
  float footprint = u_inverse.x * u_size.x;
  if (u_original) {
    color = vec4(texture(u_photo, uv, -0.5).rgb, 1.0);
    return;
  }
  vec3 x = max(texture(u_photo, uv, -0.5).rgb, 0.0);

  if (u_sharpness != 0.0) {
    vec2 d = texel * max(1.0, footprint);
    float around = 0.25 * (
      dot(texture(u_photo, uv + vec2(d.x, 0.0)).rgb, LUMA) + dot(texture(u_photo, uv - vec2(d.x, 0.0)).rgb, LUMA) +
      dot(texture(u_photo, uv + vec2(0.0, d.y)).rgb, LUMA) + dot(texture(u_photo, uv - vec2(0.0, d.y)).rgb, LUMA));
    float ratio = clamp((dot(x, LUMA) + 0.002) / (around + 0.002), 0.5, 2.0);
    x *= pow(ratio, u_sharpness * min(1.0, 2.0 / footprint));
  }

  if (u_clarity != 0.0) {
    float detail = log2(max(dot(x, LUMA), 0.0005)) - texture(u_base, uv).r;
    x *= exp2(u_clarity * clamp(detail, -2.0, 2.0));
  }

  x *= u_gain;
  if (u_lift > 0.0) {
    float y = dot(x, LUMA);
    x *= 1.0 + u_lift * exp(-y * 9.0);
  }
  float peak = max(x.r, max(x.g, x.b));
  if (peak > u_range.x) {
    vec3 each = vec3(
      shoulder(x.r, u_range.x, u_range.y), shoulder(x.g, u_range.x, u_range.y), shoulder(x.b, u_range.x, u_range.y));
    x = mix(x * shoulder(peak, u_range.x, u_range.y) / peak, each, 0.6);
  }

  vec3 c = film(x);
  float luma = dot(c, DISPLAY_LUMA);
  vec3 together = c * (tone(luma) / max(luma, 0.0005));
  c = mix(clamp(together, 0.0, 1.0), vec3(tone(c.r), tone(c.g), tone(c.b)), 0.6);

  if (!u_mono) {
    float y = dot(c, DISPLAY_LUMA);
    float top = max(c.r, max(c.g, c.b));
    float chroma = top - min(c.r, min(c.g, c.b));
    float deep = smoothstep(0.15, 0.75, chroma);
    float blue = smoothstep(0.0, 0.25, c.b - max(c.r, c.g * 0.92)) * smoothstep(0.05, 0.4, chroma);
    c = y + (c - y) * u_saturation;
    c *= 1.0 - u_chrome.x * deep * (1.0 - blue) - u_chrome.y * blue;
    // 青は暗くするだけだと灰色に寄って見えるので、色の濃さを足して深い青にする
    y = dot(c, DISPLAY_LUMA);
    c = y + (c - y) * (1.0 + 2.2 * u_chrome.y * blue);
  } else {
    c = pow(max(c, 0.0), u_tint);
  }

  if (u_grainLook.x > 0.0) {
    float y = dot(c, DISPLAY_LUMA);
    vec2 scale = vec2(7728.0, 7728.0 * u_size.y / u_size.x) / (max(1.0, u_size.x > u_size.y ? 1.0 : 1.5) * u_grainLook.y * 256.0);
    float n = texture(u_grain, uv * scale).r - 0.5;
    c += n * u_grainLook.x * (0.35 + 2.6 * y * (1.0 - y)) * 2.0;
  }

  c += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
  color = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

/** JPEG などの出来上がった画像を、付いているフィルムシミュレーションの色を取り除いて、カメラRGBへ戻す */
export const UNDEVELOP = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D u_photo;
uniform sampler3D u_film;
uniform sampler3D u_inverse;
out vec4 color;

vec3 look(sampler3D table, vec3 at) {
  return texture(table, clamp(at, 0.0, 1.0) * (32.0 / 33.0) + 0.5 / 33.0).rgb;
}

void main() {
  vec3 goal = texelFetch(u_photo, ivec2(gl_FragCoord.xy), 0).rgb;
  // 逆引きの表は粗いので、現像しなおして元の色との差を足しもどす
  vec3 aim = goal;
  vec3 x = look(u_inverse, aim);
  for (int i = 0; i < 3; i++) {
    aim = clamp(aim + 0.6 * (goal - look(u_film, x)), 0.0, 1.0);
    x = look(u_inverse, aim);
  }
  color = vec4(pow(max(x, 0.0), vec3(2.2)), 1.0);
}`;
