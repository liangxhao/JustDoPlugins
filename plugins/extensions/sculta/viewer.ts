import {
  Box3, DirectionalLight, Group, HemisphereLight, Line, LoadingManager, Material, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, NeutralToneMapping, Object3D, OrthographicCamera, PerspectiveCamera, PMREMGenerator,
  Points, Scene, Sphere, Spherical, Texture, Vector3, Vector4, WebGLRenderer, type WebGLRenderTarget,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';

import { validateGlbPreview } from './gltf-file-validation';

const verticalFov = 45;
const frameFill = 0.82;
const maxBufferEdge = 2048;
const maxBufferPixels = 2 * 1024 * 1024;
const transmissionScale = 1 / 8;
const viewDirections = {
  angled: new Vector3(1, 1, 1).normalize(),
  front: new Vector3(0, 0, 1),
  top: new Vector3(0, 1, 0),
  right: new Vector3(1, 0, 0),
} as const;
const studioViews = ['front', 'right', 'top', 'angled'] as const;
export type ModelView = keyof typeof viewDirections | 'quad';

function viewAxes(direction: Vector3) {
  const right = new Vector3(0, 1, 0).cross(direction);
  if (right.lengthSq() < 1e-12) right.set(1, 0, 0);
  right.normalize();
  return { right, up: direction.clone().cross(right) };
}

function projectedRadius(halfSize: Vector3, axis: Vector3) {
  return halfSize.x * Math.abs(axis.x) + halfSize.y * Math.abs(axis.y) + halfSize.z * Math.abs(axis.z);
}

export function fitPerspectiveDistance(halfSize: Vector3, direction: Vector3, aspect: number) {
  const { right, up } = viewAxes(direction);
  const height = Math.tan(verticalFov * Math.PI / 360) * frameFill;
  const width = height * aspect;
  let distance = 0;
  const corner = new Vector3();
  for (const x of [-halfSize.x, halfSize.x]) {
    for (const y of [-halfSize.y, halfSize.y]) {
      for (const z of [-halfSize.z, halfSize.z]) {
        corner.set(x, y, z);
        // The available frame expands with each corner's distance from the camera.
        distance = Math.max(distance, corner.dot(direction) + Math.max(
          Math.abs(corner.dot(right)) / width, Math.abs(corner.dot(up)) / height,
        ));
      }
    }
  }
  return distance + halfSize.length() * 0.005;
}

export function previewBufferSize(width: number, height: number, deviceRatio: number) {
  const scale = Math.min(deviceRatio || 1, 2, maxBufferEdge / Math.max(width, height),
    Math.sqrt(maxBufferPixels / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

function exactBuffer(bytes: Uint8Array<ArrayBuffer>) {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer
    : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function disposeModel(scene: Object3D) {
  const geometry = new Set<Mesh['geometry']>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  const pending = [scene];
  while (pending.length) {
    const object = pending.pop()!;
    for (const child of object.children) pending.push(child);
    if (!(object instanceof Mesh || object instanceof Line || object instanceof Points)) continue;
    geometry.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (materials.has(material)) continue;
      materials.add(material);
      for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value);
    }
  }
  for (const item of geometry) item.dispose();
  for (const item of materials) item.dispose();
  const images = new Set<ImageBitmap>();
  for (const item of textures) {
    if (typeof ImageBitmap !== 'undefined' && item.image instanceof ImageBitmap) images.add(item.image);
    item.dispose();
  }
  for (const image of images) image.close();
}

export interface ModelFrame {
  content: Group;
  bounds: Sphere;
  halfSize: Vector3;
  dispose(): void;
}

function frameForScene(scene: Group): ModelFrame {
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    disposeModel(scene);
  }
  try {
    const box = new Box3().setFromObject(scene);
    const bounds = box.getBoundingSphere(new Sphere());
    if (!(bounds.radius > 0) || !Number.isFinite(bounds.radius) ||
        !bounds.center.toArray().every(Number.isFinite)) {
      throw new Error('The model has no visible geometry.');
    }
    return { content: scene, bounds, halfSize: box.getSize(new Vector3()).multiplyScalar(0.5), dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

export async function loadModelFrame(bytes: Uint8Array<ArrayBuffer>): Promise<ModelFrame> {
  validateGlbPreview(bytes);
  const manager = new LoadingManager().setURLModifier(url => {
    if (!url.startsWith('blob:')) throw new Error('The 3D preview cannot load external files.');
    return url;
  });
  const loader = new GLTFLoader(manager).register(parser => {
    const buffers = new Map<string, Promise<ArrayBuffer>>();
    return {
      name: 'ScultaPreviewScene',
      beforeRoot() {
        // Three.js eagerly clones trees shared by scenes. Only the designated scene is displayed.
        const json = parser.json;
        json.scenes = [json.scenes[json.scene ?? 0]];
        json.scene = 0;
        return null;
      },
      loadBufferView(index) {
        // All views reference the same embedded BIN chunk. Reuse copies of identical byte ranges.
        const view = parser.json.bufferViews[index];
        const key = `${view.byteOffset ?? 0}:${view.byteLength}`;
        let buffer = buffers.get(key);
        if (!buffer) {
          buffer = parser.loadBufferView(index);
          buffers.set(key, buffer);
        }
        return buffer;
      },
    };
  });
  const { scene } = await loader.parseAsync(exactBuffer(bytes), '');
  return frameForScene(scene);
}

const stlHeaderBytes = 84;
const stlFaceBytes = 50;
const stlFloat = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
const stlVector = `${stlFloat}\\s+${stlFloat}\\s+${stlFloat}`;

function asciiStl(bytes: Uint8Array<ArrayBuffer>) {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
  const header = /^solid(?:[\t ][^\r\n]*)?\r?\n/.exec(source);
  const footer = /\r?\n[\t ]*endsolid(?:[\t ][^\r\n]*)?$/.exec(source);
  if (!header || !footer || footer.index <= header[0].length) throw new Error('Invalid STL file.');
  const facet = new RegExp(
    `\\s*facet\\s+normal\\s+${stlVector}\\s+outer\\s+loop(?:\\s+vertex\\s+${stlVector}){3}\\s+endloop\\s+endfacet`,
    'y',
  );
  const body = source.slice(header[0].length, footer.index).trimEnd();
  if (!body.length) throw new Error('The STL file has no triangles.');
  while (facet.lastIndex < body.length) {
    if (!facet.test(body)) throw new Error('Invalid STL mesh.');
  }
  return new TextEncoder().encode(source).buffer;
}

export function loadStlFrame(bytes: Uint8Array<ArrayBuffer>): ModelFrame {
  if (bytes.byteLength <= stlHeaderBytes) throw new Error('Invalid STL file.');
  const header = new DataView(bytes.buffer, bytes.byteOffset, stlHeaderBytes);
  const faces = header.getUint32(80, true);
  const binary = faces > 0 && stlHeaderBytes + faces * stlFaceBytes === bytes.byteLength;
  const geometry = new STLLoader().parse(binary ? exactBuffer(bytes) : asciiStl(bytes));
  const vertices = geometry.getAttribute('position');
  const normals = geometry.getAttribute('normal');
  if (!vertices || vertices.count === 0 || vertices.count % 3 !== 0 ||
      !vertices.array.every(Number.isFinite) ||
      !normals || !normals.array.every(Number.isFinite)) {
    geometry.dispose();
    throw new Error('The STL file has invalid triangle coordinates.');
  }
  const mesh = new Mesh(geometry, new MeshStandardMaterial({
    color: 0xd4dae1, roughness: 0.65, vertexColors: geometry.hasAttribute('color'),
  }));
  // Sculta emits Z-up STL and converts to Y-up for GLB.
  mesh.rotation.x = -Math.PI / 2;
  const scene = new Group();
  scene.add(mesh);
  return frameForScene(scene);
}

export function createModelViewer(
  container: HTMLElement, initialDirection = viewDirections.angled, onContextChange?: () => void,
) {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  const context = canvas.getContext('webgl2', { alpha: true, antialias: true });
  if (!context) return undefined;
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  } catch (error) {
    context.getExtension('WEBGL_lose_context')?.loseContext();
    throw error;
  }
  renderer.setClearColor(0, 0);
  renderer.toneMapping = NeutralToneMapping;
  container.append(canvas);

  const scene = new Scene();
  const camera = new PerspectiveCamera(verticalFov, 1, 0.001, 1000);
  const controls = new OrbitControls(camera, canvas);
  const wireframe = new MeshBasicMaterial({ color: 0x3b73bc, wireframe: true });
  const keyLight = new DirectionalLight(0xfff7eb, 2.4);
  keyLight.position.set(1.2, 2, 1.4);
  const edgeLight = new DirectionalLight(0xe0ecff, 1.25);
  edgeLight.position.set(-1, 1, -1.8);
  scene.add(new HemisphereLight(0xf0f7ff, 0xbbb6af, 1.35), keyLight, edgeLight);
  camera.position.copy(initialDirection);
  const quadCameras = studioViews.map(view => ({
    direction: viewDirections[view], camera: new OrthographicCamera(), viewport: new Vector4(),
  }));

  let active: ModelFrame | undefined;
  let reflections: WebGLRenderTarget | undefined;
  let reflectionFailed = false;
  let quad = false;
  let disposed = false;
  let renderRequest = 0;
  let renderWidth = 0;
  let renderHeight = 0;
  let quadLabelHeight = 30;

  function releaseReflections() {
    scene.environment = null;
    reflections?.dispose();
    reflections = undefined;
  }

  function prepareReflections(frame: ModelFrame) {
    if (reflectionFailed || !renderer.extensions.has('EXT_color_buffer_float')) return;
    let metallic = false;
    frame.content.traverse(object => {
      if (metallic || !(object instanceof Mesh)) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      metallic = materials.some(material => material instanceof MeshStandardMaterial && material.metalness > 0);
    });
    if (!metallic) {
      releaseReflections();
      return;
    }
    if (reflections) return;
    const room = new RoomEnvironment();
    const generator = new PMREMGenerator(renderer);
    try {
      reflections = generator.fromScene(room, 0.04, 0.1, 100, { size: 64 });
      scene.environment = reflections.texture;
      scene.environmentIntensity = 0.48;
    } catch {
      // Drivers without a usable reflection target still have the direct studio lights.
      reflectionFailed = true;
    } finally {
      renderer.setRenderTarget(null);
      generator.dispose();
      room.dispose();
    }
  }

  function frameQuad() {
    if (!active) return;
    const { halfSize, bounds: { center, radius } } = active;
    const leftWidth = Math.floor(renderWidth / 2);
    const bottomHeight = Math.floor(renderHeight / 2);
    for (const [index, pane] of quadCameras.entries()) {
      const isRight = index % 2 !== 0;
      const isTop = index < 2;
      const width = isRight ? renderWidth - leftWidth : leftWidth;
      const paneHeight = isTop ? renderHeight - bottomHeight : bottomHeight;
      const height = paneHeight - Math.min(quadLabelHeight, Math.floor(paneHeight / 3));
      pane.viewport.set(isRight ? leftWidth : 0, isTop ? bottomHeight : 0, width, height);
      if (!width || !height) continue;
      const { right, up } = viewAxes(pane.direction);
      const aspect = width / height;
      const halfHeight = Math.max(
        projectedRadius(halfSize, up), projectedRadius(halfSize, right) / aspect, radius * 0.005,
      ) / frameFill;
      pane.camera.left = -halfHeight * aspect;
      pane.camera.right = halfHeight * aspect;
      pane.camera.bottom = -halfHeight;
      pane.camera.top = halfHeight;
      pane.camera.near = radius * 0.001;
      pane.camera.far = radius * 5;
      pane.camera.up.copy(up);
      pane.camera.position.copy(center).addScaledVector(pane.direction, radius * 3);
      pane.camera.lookAt(center);
      pane.camera.updateProjectionMatrix();
    }
  }

  function draw() {
    if (disposed || renderRequest || renderer.getContext().isContextLost()) return;
    renderRequest = requestAnimationFrame(() => {
      renderRequest = 0;
      if (disposed || renderer.getContext().isContextLost() || !renderWidth || !renderHeight) return;
      renderer.setViewport(0, 0, renderWidth, renderHeight);
      if (quad && active) {
        renderer.clear();
        renderer.setScissorTest(true);
        try {
          for (const pane of quadCameras) {
            if (!pane.viewport.z || !pane.viewport.w) continue;
            renderer.setViewport(pane.viewport);
            renderer.setScissor(pane.viewport);
            renderView(pane.camera, pane.viewport.z, pane.viewport.w);
          }
        } finally {
          renderer.setScissorTest(false);
        }
      } else {
        renderView(camera, renderWidth, renderHeight);
      }
    });
  }
  function renderView(view: PerspectiveCamera | OrthographicCamera, width: number, height: number) {
    // Three allocates a mipmapped multisampled transmission target for each camera.
    // Limit each target to one eighth of the view dimensions and keep tiny views valid.
    renderer.transmissionResolutionScale = Math.max(transmissionScale, 1 / Math.min(width, height));
    renderer.render(scene, view);
  }
  function resize() {
    if (renderer.getContext().isContextLost()) return;
    const { clientWidth: width, clientHeight: height } = container;
    if (!width || !height) return;
    const buffer = previewBufferSize(width, height, devicePixelRatio);
    quadLabelHeight = Math.round(30 * buffer.height / height);
    if (renderWidth !== buffer.width || renderHeight !== buffer.height) {
      renderWidth = buffer.width;
      renderHeight = buffer.height;
      renderer.setSize(renderWidth, renderHeight, false);
    }
    const aspect = width / height;
    if (active && aspect !== camera.aspect) {
      const { radius } = active.bounds;
      const offset = camera.position.clone().sub(controls.target);
      const direction = offset.clone().normalize();
      const nextFit = fitPerspectiveDistance(active.halfSize, direction, aspect);
      controls.maxDistance = Math.max(radius * 80, nextFit * 2);
      camera.far = controls.maxDistance + 4 * radius;
      offset.setLength(Math.min(controls.maxDistance, Math.max(controls.minDistance,
        offset.length() * nextFit / fitPerspectiveDistance(active.halfSize, direction, camera.aspect))));
      camera.position.copy(controls.target).add(offset);
      controls.update();
    }
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    if (quad) frameQuad();
    draw();
  }
  function currentDirection() {
    return camera.position.clone().sub(controls.target).normalize();
  }
  function fit(direction = currentDirection()) {
    if (!active) return;
    const { center, radius } = active.bounds;
    const distance = fitPerspectiveDistance(active.halfSize, direction, camera.aspect);
    controls.target.copy(center);
    controls.minDistance = radius * 0.12;
    controls.maxDistance = Math.max(radius * 80, distance * 2);
    camera.near = radius * 0.001;
    camera.far = controls.maxDistance + 4 * radius;
    camera.position.copy(center).addScaledVector(direction, distance);
    camera.updateProjectionMatrix();
    controls.update();
    draw();
  }
  function releaseFrame() {
    if (active) {
      scene.remove(active.content);
      active.dispose();
      active = undefined;
    }
  }
  function loseContext() {
    cancelAnimationFrame(renderRequest);
    renderRequest = 0;
    controls.enabled = false;
    onContextChange?.();
  }

  function restoreContext() {
    releaseReflections();
    reflectionFailed = false;
    if (active) prepareReflections(active);
    controls.enabled = !quad;
    resize();
    onContextChange?.();
  }

  canvas.addEventListener('webglcontextlost', loseContext);
  canvas.addEventListener('webglcontextrestored', restoreContext);
  controls.addEventListener('change', draw);
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();

  function exitQuad() {
    if (!quad) return;
    quad = false;
    controls.enabled = !renderer.getContext().isContextLost();
    draw();
  }

  return {
    available: () => !disposed && !context.isContextLost(),
    direction: currentDirection,
    show(frame: ModelFrame) {
      if (disposed || context.isContextLost()) {
        frame.dispose();
        throw new Error('The 3D preview is unavailable.');
      }
      const direction = currentDirection();
      releaseFrame();
      active = frame;
      scene.add(frame.content);
      prepareReflections(frame);
      resize();
      fit(direction);
    },
    fit() {
      if (quad) {
        frameQuad();
        draw();
      } else fit();
    },
    exitQuad,
    setView(view: ModelView) {
      if (view === 'quad') {
        quad = true;
        controls.enabled = false;
        frameQuad();
        draw();
        return;
      }
      exitQuad();
      fit(viewDirections[view]);
    },
    setWireframe(enabled: boolean) {
      const material = enabled ? wireframe : null;
      if (scene.overrideMaterial === material) return;
      scene.overrideMaterial = material;
      draw();
    },
    orbit(horizontal: number, vertical: number) {
      if (!active || quad) return;
      const offset = camera.position.clone().sub(controls.target);
      const spherical = new Spherical().setFromVector3(offset);
      spherical.theta += horizontal;
      spherical.phi += vertical;
      spherical.makeSafe();
      camera.position.setFromSpherical(spherical).add(controls.target);
      controls.update();
      draw();
    },
    zoom(factor: number) {
      if (!active || quad) return;
      const offset = camera.position.clone().sub(controls.target);
      offset.setLength(Math.min(controls.maxDistance, Math.max(controls.minDistance, offset.length() * factor)));
      camera.position.copy(controls.target).add(offset);
      controls.update();
      draw();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(renderRequest);
      observer.disconnect();
      controls.dispose();
      canvas.removeEventListener('webglcontextlost', loseContext);
      canvas.removeEventListener('webglcontextrestored', restoreContext);
      releaseFrame();
      releaseReflections();
      wireframe.dispose();
      renderer.dispose();
      if (!context.isContextLost()) renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
