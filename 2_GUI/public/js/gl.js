// 색보정 WebGL — shared/color.mjs 의 colorParams 를 그대로 셰이더 유니폼으로 쓴다 (ffmpeg 와 같은 수식).
// 피부 보정(shared/skin.mjs)도 같은 패스에서 색보정 전에 한다: 내보내기와 같은 순서(얼룩 → 피부 → 색).
import { colorParams, isNeutral } from '/shared/color.mjs';
import { SKIN, TONE } from '/shared/skin.mjs';

const VS = `attribute vec2 p; varying vec2 v; void main(){ v = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;
const glf = x => (Number.isInteger(x) ? `${x}.0` : String(x));
// 피부 보정 미리보기: 5×5 표본(간격 0.6σ)으로 양방향 필터를 흉내낸다. 내보내기의 ffmpeg bilateral 처럼 Y·U·V 평면마다
// 따로(평면 값 0~1 기준 σ) 가중 평균. 마스크는 표본들의 평균 U·V(BT.709 TV 범위, ffmpeg 평면 값과 같은 0~255)로 판정.
const FS = `precision mediump float;
uniform sampler2D u; uniform mat3 M; uniform vec4 P; uniform vec4 S; uniform float K; varying vec2 v;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
// rgb → (y, cb, cr): BT.709. 평면 값(0~1)으로는 Y = 16/255 + y·219/255, U = 128/255 + cb·224/255
vec3 ycc(vec3 c){ float y = dot(c, LUMA); return vec3(y, (c.b - y) / 1.8556, (c.r - y) / 1.5748); }
const vec3 PLANE = vec3(${glf(219 / 255 / SKIN.sigmaR)}, ${glf(224 / 255 / SKIN.sigmaR)}, ${glf(224 / 255 / SKIN.sigmaR)});
float band(float x, float a, float b){ return clamp((x - a) / ${glf(SKIN.soft)}, 0.0, 1.0) * clamp((b - x) / ${glf(SKIN.soft)}, 0.0, 1.0); }
void main(){
  vec2 uv = vec2(v.x, 1.0 - v.y);
  vec4 c = texture2D(u, uv);
  vec3 rgb = c.rgb;
  if (S.x > 0.0 || S.w > 0.0) {
    vec3 q0 = ycc(rgb), acc = vec3(0.0), ws = vec3(0.0), avg = vec3(0.0);
    float wg = 0.0;
    for (int i = -2; i <= 2; i++) for (int j = -2; j <= 2; j++) {
      vec3 q = ycc(texture2D(u, uv + vec2(float(i), float(j)) * S.yz).rgb);
      float g = exp(-float(i * i + j * j) * 0.18);
      vec3 d = (q - q0) * PLANE, w = g * exp(-0.5 * d * d);
      acc += q * w; ws += w; avg += q * g; wg += g;
    }
    vec3 s = acc / ws;
    avg /= wg;
    float mu = band(128.0 + 224.0 * avg.y, ${glf(SKIN.u[0])}, ${glf(SKIN.u[1])}), cr = 128.0 + 224.0 * avg.z;
    float m = mu * band(cr, ${glf(SKIN.v[0])}, ${glf(SKIN.v[1])}) * S.x;
    vec3 sm = vec3(s.x + 1.5748 * s.z, s.x - 0.1873 * s.y - 0.4681 * s.z, s.x + 1.8556 * s.y);
    rgb = mix(rgb, clamp(sm, 0.0, 1.0), m);
    vec3 t = ycc(rgb); // 피부 톤 밝게 (TONE)
    t = vec3(pow(clamp(t.x, 0.0, 1.0), ${glf(TONE.gamma)}), t.y * ${glf(TONE.u)}, t.z * ${glf(TONE.v)});
    vec3 tb = vec3(t.x + 1.5748 * t.z, t.x - 0.1873 * t.y - 0.4681 * t.z, t.x + 1.8556 * t.y);
    rgb = mix(rgb, clamp(tb, 0.0, 1.0), mu * band(cr, ${glf(TONE.vMin)}, ${glf(SKIN.v[1])}) * S.w);
  }
  rgb = clamp(M * rgb, 0.0, 1.0);
  rgb = (pow(rgb * P.x, vec3(P.w)) - 0.5) * P.y + 0.5 + P.z;
  rgb = (rgb - K) / (1.0 - K);
  gl_FragColor = vec4(clamp(rgb, 0.0, 1.0), c.a);
}`;

export class ColorGL {
  constructor() {
    this.canvas = document.createElement('canvas');
    const gl = (this.gl = this.canvas.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true }));
    if (!gl) { this.failed = true; return; }
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    this.uM = gl.getUniformLocation(prog, 'M');
    this.uP = gl.getUniformLocation(prog, 'P');
    this.uS = gl.getUniformLocation(prog, 'S');
    this.uK = gl.getUniformLocation(prog, 'K');
  }

  // source 를 (피부 보정 →) 색보정한 캔버스를 돌려준다. 둘 다 없거나 WebGL 이 없으면 source 그대로.
  // skin = skinKey(clip) = { skin, tone } 세기 0~1 (shared/skin.mjs)
  apply(source, color, w, h, { skin = 0, tone = 0 } = {}) {
    if (this.failed || (isNeutral(color) && !(skin > 0 || tone > 0))) return source;
    const gl = this.gl;
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    gl.viewport(0, 0, w, h);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source); } catch { return source; }
    const { matrix: m, E, C, B, G, K } = colorParams(color);
    // GLSL mat3 은 열 우선
    gl.uniformMatrix3fv(this.uM, false, [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
    gl.uniform4f(this.uP, E, C, B, G);
    gl.uniform1f(this.uK, K);
    // σ 는 원본 짧은 변 1080px 기준 → 원본 픽셀로 바꿔 표본 간격(0.6σ)을 텍스처 좌표로
    const sw = source.videoWidth || source.naturalWidth || source.width, sh = source.videoHeight || source.naturalHeight || source.height;
    const step = (0.6 * SKIN.sigmaS * Math.min(sw, sh)) / 1080;
    gl.uniform4f(this.uS, skin > 0 ? Math.min(1, skin) : 0, step / sw, step / sh, tone > 0 ? Math.min(1, tone) : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }
}

export const colorGL = new ColorGL();
