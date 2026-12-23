// @ts-check
/**
 * GLSL fragment shader snippet providing derivative-antialiased procedural grid and checkerboard evaluators.
 * Expects WebGL2 `dFdx`/`dFdy` derivatives.
 * @type {string}
 */
export const ANALYTICAL_GRID_FRAG_PARS = `
#ifndef ANALYTICAL_GRID_GLSL
#define ANALYTICAL_GRID_GLSL
vec2 evalGridDeriv(vec2 uv) { vec4 d = vec4(dFdx(uv), dFdy(uv)); return vec2(length(d.xz), length(d.yw)); }
float evalPristineGrid(vec2 uv, vec2 uvDeriv, float lineWidth) {
  float w = clamp(lineWidth, 1e-4, 0.5); vec2 deriv = max(uvDeriv, vec2(1e-5)), d = clamp(deriv, vec2(1e-5), vec2(1.0)), uL = fract(uv + 0.5 * w);
  vec2 a = uL - 0.5 * d, b = uL + 0.5 * d, pA = floor(a) * w + min(fract(a), vec2(w)), pB = floor(b) * w + min(fract(b), vec2(w));
  vec2 g = mix(clamp((pB - pA) / d, vec2(0.0), vec2(1.0)), vec2(w), smoothstep(0.75, 1.0, deriv));
  return clamp(g.x + g.y - g.x * g.y, 0.0, 1.0);
}
float evalAnalyticalChecker(vec2 uv, vec2 uvDeriv) {
  vec2 deriv = max(uvDeriv, vec2(1e-5)), d = clamp(deriv, vec2(1e-5), vec2(2.0)), uL = fract(uv * 0.5) * 2.0;
  vec2 a = uL - 0.5 * d, b = uL + 0.5 * d, triA = 1.0 - abs(fract(a * 0.5) * 2.0 - 1.0), triB = 1.0 - abs(fract(b * 0.5) * 2.0 - 1.0);
  vec2 i = mix(clamp((triB - triA) / d, vec2(-1.0), vec2(1.0)), vec2(0.0), smoothstep(1.4, 2.0, deriv));
  return 0.5 - 0.5 * i.x * i.y;
}
#endif
`;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const clampRange = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const fract = (x) => x - Math.floor(x);
const smoothstep = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
/**
 * Evaluates a 1D anti-aliased grid line mask in `[0, 1]` using box-filtered analytical coverage.
 * CPU reference mirror of `evalPristineGrid` in `ANALYTICAL_GRID_FRAG_PARS`.
 * @param {number} u - Scalar texture/world coordinate.
 * @param {number} uvDeriv - Screen-space derivative magnitude (`|dFdx| + |dFdy|`).
 * @param {number} lineWidth - Normalized line thickness in `(0, 0.5]` UV units.
 * @returns {number} Coverage in `[0, 1]`.
 */
export function evalPristineGrid1D(u, uvDeriv, lineWidth) {
  const [w, deriv] = [clampRange(lineWidth, 1e-4, 0.5), Math.max(Math.abs(uvDeriv), 1e-5)];
  const [d, uLocal] = [clampRange(deriv, 1e-5, 1), fract(u + 0.5 * w)];
  const [a, b] = [uLocal - 0.5 * d, uLocal + 0.5 * d];
  const g = clamp01((Math.floor(b) * w + Math.min(fract(b), w) - (Math.floor(a) * w + Math.min(fract(a), w))) / d);
  return g + (w - g) * smoothstep(0.75, 1, deriv);
}
/**
 * Evaluates a 2D anti-aliased grid line mask in `[0, 1]` by probabilistic union of 1D axes.
 * @param {number} u - Horizontal coordinate.
 * @param {number} v - Vertical coordinate.
 * @param {number} du - Derivative magnitude along `u`.
 * @param {number} dv - Derivative magnitude along `v`.
 * @param {number} lineWidth - Normalized line thickness in `(0, 0.5]` UV units.
 * @returns {number} Combined grid coverage in `[0, 1]`.
 */
export function evalPristineGrid2D(u, v, du, dv, lineWidth) {
  const [gx, gy] = [evalPristineGrid1D(u, du, lineWidth), evalPristineGrid1D(v, dv, lineWidth)];
  return clamp01(gx + gy - gx * gy);
}
function evalCheckerAxis1D(u, uvDeriv) {
  const deriv = Math.max(Math.abs(uvDeriv), 1e-5);
  const [d, uLocal] = [clampRange(deriv, 1e-5, 2), fract(u * 0.5) * 2];
  const [a, b] = [uLocal - 0.5 * d, uLocal + 0.5 * d];
  const triA = 1 - Math.abs(fract(a * 0.5) * 2 - 1);
  const triB = 1 - Math.abs(fract(b * 0.5) * 2 - 1);
  return clampRange((triB - triA) / d, -1, 1) * (1 - smoothstep(1.4, 2, deriv));
}
/**
 * Evaluates a 2D anti-aliased checkerboard pattern in `[0, 1]` using box-filtered triangle waves.
 * CPU reference mirror of `evalAnalyticalChecker` in `ANALYTICAL_GRID_FRAG_PARS`.
 * @param {number} u - Horizontal coordinate.
 * @param {number} v - Vertical coordinate.
 * @param {number} du - Derivative magnitude along `u`.
 * @param {number} dv - Derivative magnitude along `v`.
 * @returns {number} Filtered checker intensity in `[0, 1]`.
 */
export const evalAnalyticalChecker2D = (u, v, du, dv) =>
  0.5 - 0.5 * evalCheckerAxis1D(u, du) * evalCheckerAxis1D(v, dv);
