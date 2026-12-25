import { focalScale, HALF_DEPTH, type Pose, type Viewport } from "./camera";
import type { PlacedBlock } from "./layout";
import { type DieTextures, LABEL_SCALE, TEXTURE_UNITS } from "./texture";

const MAX_LIT = 40;
/** Font size in device pixels under which a name is left out. */
export const LEGIBLE = 8;

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2. - 1., 0, 1);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 size, shift, light;
uniform vec3 camera, target;
uniform float focal, roll, texel, dim, sweep;
uniform int samples, lit;
uniform vec4 blocks[${MAX_LIT}];
uniform sampler2D die, labels;
out vec4 color;

const vec3 HALF = vec3(.5, .5, ${HALF_DEPTH});

// Thin-film interference: one phase per wavelength of red, green and blue.
vec3 film(float x) {
  return .5 + .5 * cos(6.28318 * (x * vec3(1., 1.22, 1.52) + vec3(.02, .0, -.06)));
}
// First-order diffraction off the grating of parallel wires.
vec3 spectrum(float x) {
  x = fract(x);
  return clamp(vec3(1.5 - abs(4. * x - 3.), 1.5 - abs(4. * x - 2.), 1.5 - abs(4. * x - 1.)), 0., 1.);
}
float emphasis(vec2 uv) {
  if (dim <= 0.) return 1.;
  for (int i = 0; i < lit; i++) {
    vec4 b = blocks[i];
    if (uv.x > b.x && uv.y > b.y && uv.x < b.z && uv.y < b.w) return 1.;
  }
  return 1. - dim;
}

vec4 shade(vec2 pixel) {
  vec2 q = (pixel - .5 * size) / size.y - shift;
  vec3 forward = normalize(target - camera);
  vec3 right = normalize(cross(forward, vec3(sin(roll), cos(roll), 0.)));
  vec3 up = cross(right, forward);
  vec3 ray = normalize(forward * focal + right * q.x + up * q.y);

  vec3 inv = 1. / ray, n = inv * camera, k = abs(inv) * HALF;
  vec3 a = -n - k, b = -n + k;
  float near = max(max(a.x, a.y), a.z), far = min(min(b.x, b.y), b.z);
  vec3 L = normalize(vec3(-.55 + light.x * .9, .62 + light.y * .9, .75));

  if (near > far || far < 0.) {
    if (ray.z >= 0.) return vec4(0);
    vec3 ground = camera + ray * ((-HALF.z - camera.z) / ray.z);
    vec2 fall = ground.xy - vec2(.05 - light.x * .06, -.06 - light.y * .06);
    float soft = exp(-length(max(abs(fall) - .485, 0.)) * 11.) * .55;
    float contact = exp(-length(max(abs(ground.xy) - .5, 0.)) * 70.) * .35;
    float shadow = min(soft + contact, .88);
    return vec4(vec3(.05, .07, .15) * .66, .66) * shadow;
  }

  vec3 p = camera + ray * near;
  if (p.z < HALF.z - .0004) {
    float edge = .5 + .5 * dot(normalize(vec3(p.xy * step(.4995, abs(p.xy)), 0.)), L);
    return vec4(vec3(.30, .31, .35) * edge + .12, 1);
  }

  vec2 uv = vec2(p.x + .5, .5 - p.y);
  vec4 s = texture(die, uv);
  float hx = texture(die, uv + vec2(texel, 0)).g - texture(die, uv - vec2(texel, 0)).g;
  float hy = texture(die, uv + vec2(0, texel)).g - texture(die, uv - vec2(0, texel)).g;
  vec3 N = normalize(vec3(-hx * .30, hy * .30, 1.));
  vec3 V = -ray, H = normalize(L + V);
  float facing = max(dot(N, V), .05);

  float thickness = s.r * 2.25 + .35 + .22 * sin(p.x * 3.1 + p.y * 2.3) + .30 * light.x + .22 * light.y;
  vec3 c = pow(film(thickness * sqrt(1. - (1. - facing * facing) / 2.1)), vec3(1.35));
  vec3 metal = mix(vec3(.80, .74, .66), vec3(.95, .93, .9), .4);
  float sheen = pow(max(dot(N, H), 0.), 14.);
  float across = p.x * .75 + p.y * .66 + .02 + light.x * .5 - light.y * .34;
  float lobe = exp(-pow(across / .42, 2.)) + .8 * exp(-pow((across - sweep) / .16, 2.));

  vec3 col = c * (.20 + .62 * lobe + .35 * sheen);
  vec2 wires = s.b > .5 ? vec2(1, 0) : vec2(0, 1);
  float order = dot(H.xy + p.xy * .55, wires) * (3.2 + 4. * s.b);
  col += spectrum(order + s.b * 2.) * smoothstep(.05, .3, s.b) * (.10 + .55 * lobe) * .62 * s.g;
  col = mix(col, metal * (.32 + .85 * lobe + .4 * sheen) * mix(vec3(1), c * 1.35, .45), smoothstep(.72, 1., s.g) * .72);
  col *= .55 + .62 * s.g;
  col += vec3(.75, .85, 1.) * pow(max(dot(reflect(-L, N), V), 0.), 60.) * .5;
  col += .05 * vec3(.35, .45, .9);
  float keep = emphasis(uv);
  float luma = dot(col, vec3(.3, .59, .11));
  col = mix(vec3(luma), col, .80 * mix(.35, 1., keep)) * keep;
  col = 1. - exp(-col * 1.9);
  col = pow(col, vec3(.94));

  vec3 name = texture(labels, uv, -.6).rgb;
  // Height of the letters in pixels, foreshortened as the face is.
  float letters = name.b * ${(LABEL_SCALE / TEXTURE_UNITS).toFixed(6)} * focal * size.y / near * max(-ray.z, .0);
  float legible = smoothstep(${LEGIBLE.toFixed(1)}, ${(LEGIBLE + 0.5).toFixed(1)}, letters);
  vec3 plate = vec3(.045, .05, .075) + .05 * lobe;
  vec3 ink = vec3(.90, .92, .95) + .10 * lobe;
  col = mix(col, plate * mix(.6, 1., keep), name.g * .95 * legible);
  col = mix(col, ink * mix(.45, 1., keep), smoothstep(.12, .82, name.r) * legible);
  return vec4(col, 1);
}

void main() {
  if (samples == 1) {
    color = shade(gl_FragCoord.xy);
    return;
  }
  vec4 sum = vec4(0);
  for (int i = 0; i < 4; i++) sum += shade(gl_FragCoord.xy + vec2(i % 2, i / 2) * .5 - .25);
  color = sum / 4.;
}`;

export interface Frame {
  pose: Pose;
  /** Tilt of the light, each axis within -1..1. */
  light: readonly [number, number];
  /** Position of the passing glint; far from 0 it is off the die. */
  sweep: number;
  lit: readonly PlacedBlock[];
  /** How far the unlit blocks fade, 0..1. */
  dim: number;
  fine: boolean;
}

export interface DieRenderer {
  draw(frame: Frame, viewport: Viewport): void;
  dispose(): void;
}

/** Null when this browser cannot draw it; the poster stays then. */
export function createDieRenderer(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  { layers, labels }: Pick<DieTextures, "layers" | "labels">,
): DieRenderer | null {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: false,
    depth: false,
    premultipliedAlpha: true,
    powerPreference: "high-performance",
  }) as WebGL2RenderingContext | null;
  if (!gl) return null;

  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error(
      gl.getProgramInfoLog(program),
      ...(gl.getAttachedShaders(program) ?? []).map((shader) =>
        gl.getShaderInfoLog(shader),
      ),
    );
    return null;
  }
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL, not a hook
  gl.useProgram(program);

  const texel = 1 / layers.width;
  const anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  const upload = (unit: number, bitmap: ImageBitmap, compact: boolean) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      compact ? gl.RGB565 : gl.RGBA,
      compact ? gl.RGB : gl.RGBA,
      compact ? gl.UNSIGNED_SHORT_5_6_5 : gl.UNSIGNED_BYTE,
      bitmap,
    );
    bitmap.close();
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      gl.LINEAR_MIPMAP_LINEAR,
    );
    if (anisotropy) {
      gl.texParameterf(
        gl.TEXTURE_2D,
        anisotropy.TEXTURE_MAX_ANISOTROPY_EXT,
        Math.min(
          12,
          gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT),
        ),
      );
    }
  };
  upload(0, layers, false);
  upload(1, labels, true);

  const at = (name: string) => gl.getUniformLocation(program, name);
  const uniforms = {
    size: at("size"),
    shift: at("shift"),
    light: at("light"),
    camera: at("camera"),
    target: at("target"),
    focal: at("focal"),
    roll: at("roll"),
    texel: at("texel"),
    dim: at("dim"),
    sweep: at("sweep"),
    samples: at("samples"),
    lit: at("lit"),
    blocks: at("blocks"),
  };
  gl.uniform1i(at("die"), 0);
  gl.uniform1i(at("labels"), 1);

  return {
    draw({ pose, light, sweep, lit, dim, fine }, viewport) {
      const { width, height } = canvas;
      const shown = lit.slice(0, MAX_LIT);
      gl.viewport(0, 0, width, height);
      gl.uniform2f(uniforms.size, width, height);
      gl.uniform2f(
        uniforms.shift,
        (pose.shift[0] * viewport.width) / viewport.height,
        pose.shift[1],
      );
      gl.uniform2f(uniforms.light, light[0], light[1]);
      gl.uniform3f(uniforms.camera, ...pose.camera);
      gl.uniform3f(uniforms.target, ...pose.target);
      gl.uniform1f(uniforms.focal, pose.focal * focalScale(viewport));
      gl.uniform1f(uniforms.roll, pose.roll);
      gl.uniform1f(uniforms.texel, texel);
      gl.uniform1f(uniforms.dim, shown.length > 0 ? dim : 0);
      gl.uniform1f(uniforms.sweep, sweep);
      gl.uniform1i(uniforms.samples, fine ? 4 : 1);
      gl.uniform1i(uniforms.lit, shown.length);
      if (shown.length > 0) {
        gl.uniform4fv(
          uniforms.blocks,
          shown.flatMap((b) => [b.x, b.y, b.x + b.w, b.y + b.h]),
        );
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
