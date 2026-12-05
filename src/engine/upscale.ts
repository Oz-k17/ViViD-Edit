/**
 * 小さい素材をきれいに拡大する（書き出しのときだけ。GPU の WebGL2 で）。
 *
 * 720p の録画を 1080p で書き出す・3 分割の帯で一部を大きく切り抜く、のように素材より大きく描くとき、
 * キャンバスの拡大（ほぼ双線形）だけだと輪郭がぼやける。ここでは 2 段で描く:
 * 1. Catmull-Rom（3 次）で拡大する（双線形より輪郭がにじまない）
 * 2. 輪郭の強さに合わせて鋭くする（AMD の CAS と同じ考え方: 周りとの差が小さい所ほど強く、
 *    もともとはっきりした所・平らな所は控えめにして、輪郭の白い縁取り（リンギング）を出さない）
 * 学習済みの網（AI）ではないので、無い細部は作らない。そのぶん、どの端末でも速く、絵を作り変えない。
 * WebGL2 が無い・失敗したときは null を返す（呼び出し側はふつうの拡大で描く）。
 */

const VERT = `#version 300 es
in vec2 p;
out vec2 uv;
void main() {
  uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

/** Catmull-Rom の拡大。src は素材の中の切り抜き範囲（0〜1）。 */
const BICUBIC = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform sampler2D tex;
uniform vec2 texSize;
uniform vec4 src;
vec4 cubic(float x) {
  float x2 = x * x, x3 = x2 * x;
  return vec4(-0.5*x3 + x2 - 0.5*x, 1.5*x3 - 2.5*x2 + 1.0, -1.5*x3 + 2.0*x2 + 0.5*x, 0.5*x3 - 0.5*x2);
}
void main() {
  vec2 pos = (src.xy + uv * src.zw) * texSize - 0.5;
  vec2 f = fract(pos);
  vec2 base = floor(pos);
  vec4 wx = cubic(f.x), wy = cubic(f.y);
  vec4 sum = vec4(0.0);
  for (int j = 0; j < 4; j++) {
    vec4 row = vec4(0.0);
    for (int i = 0; i < 4; i++) {
      vec2 at = clamp(base + vec2(float(i) - 1.0, float(j) - 1.0), vec2(0.0), texSize - 1.0);
      row += texelFetch(tex, ivec2(at), 0) * wx[i];
    }
    sum += row * wy[j];
  }
  color = clamp(sum, 0.0, 1.0);
}`;

/** 輪郭に合わせて鋭くする（CAS と同じ考え方）。 */
const SHARPEN = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform sampler2D tex;
uniform vec2 texSize;
uniform float amount;
void main() {
  // 1 段目と同じ画素の並び（下が 0）で読む。
  ivec2 c = ivec2(gl_FragCoord.xy);
  ivec2 m = ivec2(texSize) - 1;
  vec3 e = texelFetch(tex, c, 0).rgb;
  vec3 b = texelFetch(tex, clamp(c + ivec2(0, -1), ivec2(0), m), 0).rgb;
  vec3 d = texelFetch(tex, clamp(c + ivec2(-1, 0), ivec2(0), m), 0).rgb;
  vec3 f = texelFetch(tex, clamp(c + ivec2(1, 0), ivec2(0), m), 0).rgb;
  vec3 h = texelFetch(tex, clamp(c + ivec2(0, 1), ivec2(0), m), 0).rgb;
  vec3 mn = min(min(min(d, e), min(f, b)), h);
  vec3 mx = max(max(max(d, e), max(f, b)), h);
  // 周りとの差が小さい（柔らかい）所ほど強く、もう差の大きい所は弱く。
  vec3 w = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, 1e-4), 0.0, 1.0)) * (-1.0 / mix(8.0, 5.0, amount));
  vec3 outc = (e + (b + d + f + h) * w) / (1.0 + 4.0 * w);
  color = vec4(clamp(outc, 0.0, 1.0), 1.0);
}`;

interface Gl {
  gl: WebGL2RenderingContext;
  canvas: HTMLCanvasElement;
  bicubic: WebGLProgram;
  sharpen: WebGLProgram;
  source: WebGLTexture;
  mid: WebGLTexture;
  fb: WebGLFramebuffer;
}

let state: Gl | null | undefined;
/** 試験用: GPU の無い（ソフトウェアで描く）WebGL でも使う。 */
let allowSoftware = false;
export function setUpscaleSoftwareAllowedForTest(value: boolean): void {
  allowSoftware = value;
  state = undefined;
}

function compile(gl: WebGL2RenderingContext, frag: string): WebGLProgram {
  const make = (type: number, text: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, text);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, make(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, make(gl.FRAGMENT_SHADER, frag));
  gl.bindAttribLocation(prog, 0, 'p');
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
  return prog;
}

function texture(gl: WebGL2RenderingContext): WebGLTexture {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

function setup(): Gl | null {
  if (state !== undefined) return state;
  try {
    const canvas = document.createElement('canvas');
    // GPU が無く、ソフトウェアで描く WebGL しか無い端末では使わない（試験の環境では、書き出しが 25 倍遅くなった）。
    const gl = canvas.getContext('webgl2', {
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      antialias: false,
      failIfMajorPerformanceCaveat: !allowSoftware,
    });
    if (!gl) return (state = null);
    // failIfMajorPerformanceCaveat で断られないソフトウェアの描き手（Chromium の SwiftShader など）も、名前で見分ける。
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    if (!allowSoftware && /swiftshader|llvmpipe|softpipe|software/i.test(renderer)) return (state = null);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    state = {
      gl,
      canvas,
      bicubic: compile(gl, BICUBIC),
      sharpen: compile(gl, SHARPEN),
      source: texture(gl),
      mid: texture(gl),
      fb: gl.createFramebuffer()!,
    };
    canvas.addEventListener('webglcontextlost', () => {
      state = undefined;
    });
    return state;
  } catch {
    return (state = null);
  }
}

/** この端末で使えるか。 */
export function upscaleAvailable(): boolean {
  return setup() !== null;
}

/** 拡大の差が小さいとき（1.2 倍未満）は使わない（ふつうの拡大と見分けがつかず、手間だけかかる）。 */
export const UPSCALE_MIN_RATIO = 1.2;
const MAX_EDGE = 4096;

/**
 * 素材の src 範囲（画素）を、dw × dh 画素へ拡大して返す（返すキャンバスは使い回すので、すぐ描くこと）。
 * 使えないとき・拡大でないときは null。
 */
export function upscale(
  frame: TexImageSource,
  src: { sx: number; sy: number; sw: number; sh: number },
  frameSize: { width: number; height: number },
  dw: number,
  dh: number,
  amount = 0.6,
): HTMLCanvasElement | null {
  const w = Math.round(dw);
  const h = Math.round(dh);
  if (w < 2 || h < 2 || w > MAX_EDGE || h > MAX_EDGE) return null;
  if (w < src.sw * UPSCALE_MIN_RATIO && h < src.sh * UPSCALE_MIN_RATIO) return null;
  const s = setup();
  if (!s) return null;
  const { gl } = s;
  try {
    if (s.canvas.width !== w || s.canvas.height !== h) {
      s.canvas.width = w;
      s.canvas.height = h;
    }
    // 素材を貼る。
    gl.bindTexture(gl.TEXTURE_2D, s.source);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
    // 1 段目: 拡大を中間の絵へ。
    gl.bindTexture(gl.TEXTURE_2D, s.mid);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, s.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, s.mid, 0);
    gl.viewport(0, 0, w, h);
    gl.useProgram(s.bicubic);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, s.source);
    gl.uniform1i(gl.getUniformLocation(s.bicubic, 'tex'), 0);
    gl.uniform2f(gl.getUniformLocation(s.bicubic, 'texSize'), frameSize.width, frameSize.height);
    gl.uniform4f(
      gl.getUniformLocation(s.bicubic, 'src'),
      src.sx / frameSize.width,
      src.sy / frameSize.height,
      src.sw / frameSize.width,
      src.sh / frameSize.height,
    );
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // 2 段目: 鋭くして、キャンバスへ。
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(s.sharpen);
    gl.bindTexture(gl.TEXTURE_2D, s.mid);
    gl.uniform1i(gl.getUniformLocation(s.sharpen, 'tex'), 0);
    gl.uniform2f(gl.getUniformLocation(s.sharpen, 'texSize'), w, h);
    gl.uniform1f(gl.getUniformLocation(s.sharpen, 'amount'), Math.max(0, Math.min(1, amount)));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return gl.getError() === gl.NO_ERROR ? s.canvas : null;
  } catch {
    return null;
  }
}
