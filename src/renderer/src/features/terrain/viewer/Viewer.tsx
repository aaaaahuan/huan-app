import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { Button } from '@renderer/components/Button';
import { assetReader, metadataSchema } from './assets';
import { featureNames, previewFeatureKeys, loadFeatures, type FeatureControl } from './features';
import './viewer.css';

function disposeScene(scene: THREE.Scene) {
  const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>();
  scene.traverse(o => { if (o instanceof THREE.Mesh) { geometries.add(o.geometry); for (const m of Array.isArray(o.material) ? o.material : [o.material]) materials.add(m); } });
  for (const g of geometries) g.dispose();
  for (const m of materials) m.dispose();
  scene.clear();
}
export function Viewer({ id, active, onRetry, retrying }: { id: string; active: boolean; onRetry(): void; retrying: boolean }) {
  const animate = useRef<() => void>(() => {}), pause = useRef<() => void>(() => {});
  const visible = useRef(active);
  useEffect(() => { visible.current = active; if (active) animate.current(); else pause.current(); }, [active]);
  const host = useRef<HTMLDivElement>(null), toggle = useRef<(key: string) => void>(() => {}), reset = useRef<() => void>(() => {});
  const [controls, setControls] = useState<FeatureControl[]>([]), [status, setStatus] = useState('正在载入地形…'), [error, setError] = useState('');
  const [legend, setLegend] = useState<{ id: number; name: string; hex: string }[]>([]);
  const [downloading, setDownloading] = useState<'stl' | '3mf' | null>(null), [ready, setReady] = useState(false);
  const [linkedFormat, setLinkedFormat] = useState<'stl' | '3mf' | null>(null);
  const [dragMode, setDragMode] = useState<'rotate' | 'pan'>('rotate');
  const navigation = useRef<OrbitControls | null>(null);
  const downloadRequest = useRef<symbol | null>(null);
  useEffect(() => {
    if (navigation.current) navigation.current.mouseButtons.LEFT = dragMode === 'pan' ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  }, [dragMode, ready]);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    setReady(false); setLinkedFormat(null); setDownloading(null); setError(''); setControls([]); setLegend([]); setStatus('正在载入地形…');
    let alive = true, frame = 0;
    let renderer: THREE.WebGLRenderer | undefined, orbit: OrbitControls | undefined, observer: ResizeObserver | undefined;
    let features: Awaited<ReturnType<typeof loadFeatures>> | undefined, source: THREE.BufferGeometry | undefined;
    const scene = new THREE.Scene(); scene.background = new THREE.Color('#e4e9e5');
    const read = assetReader(id);
    void (async () => {
      const meta = metadataSchema.parse(JSON.parse(new TextDecoder().decode(await read('metadata.json'))));
      if (!alive) return;
      setLegend(meta.palette);
      setControls(previewFeatureKeys(meta).map(key => ({
        key, enabled: meta.feature_status ? meta.feature_status[key]?.state === 'present' : true,
        available: meta.feature_status?.[key]?.state !== 'failed', reason: meta.feature_status?.[key]?.state === 'failed' ? meta.feature_status[key].error ?? '生成失败' : undefined
      })));
      renderer = new THREE.WebGLRenderer({ antialias: true }); renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.domElement.setAttribute('aria-label', '三维地形，可切换拖动旋转或平移，右键拖动或方向键平移，滚轮缩放'); renderer.domElement.tabIndex = 0; element.append(renderer.domElement);
      const camera = new THREE.PerspectiveCamera(36, 1, .1, 3000); camera.up.set(0, 0, 1);
      const material = new THREE.MeshStandardMaterial({ color: '#C6CBB5', roughness: .85 });
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material); scene.add(mesh);
      scene.add(new THREE.HemisphereLight(0xffffff, 0x737c69, 2.4)); const sun = new THREE.DirectionalLight(0xfff1dc, 3.3); sun.position.set(-100, -100, 280); scene.add(sun);
      let linkedObject: THREE.Object3D | undefined;
      if (meta.linked_model) {
        setLinkedFormat(meta.linked_model);
        if (meta.linked_model === '3mf') {
          linkedObject = new ThreeMFLoader().parse(await read('terrain.3mf', 'models'));
          if (!alive) { const discarded = new THREE.Scene(); discarded.add(linkedObject); disposeScene(discarded); return; }
          scene.add(linkedObject); mesh.visible = false;
        } else { mesh.geometry.dispose(); mesh.geometry = new STLLoader().parse(await read('terrain.stl','models')); }
        if (alive) setStatus('已加载关联模型 · 下载保留原文件');
      } else if (meta.native_core_only) {
        mesh.geometry.dispose(); mesh.geometry = new STLLoader().parse(await read('terrain.stl', 'models'));
        if (alive) setStatus('DEM 核心 · 路线、地表、房屋与刻度尚未构建');
      } else {
        const [v, f, m] = await Promise.all([read('vertices.bin'), read('faces.bin'), read('face_materials.bin')]);
        source = new THREE.BufferGeometry(); const positions = new Float32Array(v), indices = new Uint32Array(f), ids = new Uint8Array(m);
        if (positions.length % 3 || indices.length % 3 || ids.length !== indices.length / 3 || positions.some(n => !Number.isFinite(n)) || indices.some(n => n >= positions.length / 3)) throw new Error('预览网格数据无效');
        source.setAttribute('position', new THREE.BufferAttribute(positions, 3)); source.setIndex(new THREE.BufferAttribute(indices, 1)); source.computeVertexNormals();
        mesh.geometry.dispose(); mesh.geometry = source.toNonIndexed(); const colors = new Float32Array(indices.length * 3), palette = new Map(meta.palette.map(p => [p.id, new THREE.Color(p.hex)]));
        for (let i = 0; i < ids.length; i++) for (let j = 0; j < 3; j++) (palette.get(ids[i]) ?? new THREE.Color('#C6CBB5')).toArray(colors, i * 9 + j * 3);
        mesh.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3)); material.color.set('white'); material.vertexColors = true;
        if (meta.preview_layers) features = await loadFeatures(meta, read, source, mesh, scene, element, setControls, () => alive);
        if (alive) setStatus(meta.preview_layers ? '下载随轨迹路径开关变化 · 其余图层仅影响预览' : '原生网格 · 未保存可切换图层');
      }
      if (!alive) { features?.dispose(); source?.dispose(); disposeScene(scene); return; }
      mesh.geometry.computeBoundingBox(); const box = linkedObject ? new THREE.Box3().setFromObject(linkedObject) : mesh.geometry.boundingBox!, center = box.getCenter(new THREE.Vector3());
      if (box.isEmpty() || !Number.isFinite(box.min.z)) throw new Error('关联模型没有可显示的几何');
      orbit = new OrbitControls(camera, renderer.domElement); orbit.target.copy(center); orbit.enableDamping = true; orbit.listenToKeyEvents(renderer.domElement); orbit.minDistance = 15; orbit.maxDistance = 1000; orbit.maxPolarAngle = Math.PI * .495;
      orbit.enablePan = true; orbit.screenSpacePanning = true; orbit.zoomToCursor = true; navigation.current = orbit;
      const resetView = () => { const factor = Math.max(1, .95 / camera.aspect) * 1.15 * (meta.linked_model ? Math.max(...box.getSize(new THREE.Vector3()).toArray()) / 180 : 1); camera.position.set(center.x + 190 * factor, center.y - 245 * factor, center.z + 240 * factor); orbit?.target.copy(center); orbit?.update(); };
      reset.current = resetView; toggle.current = key => features?.toggle(key);
      const resize = () => { if (!renderer) return; const w = Math.max(1, element.clientWidth), h = Math.max(1, element.clientHeight); camera.aspect = w / h; camera.updateProjectionMatrix(); renderer.setSize(w, h); };
      observer = new ResizeObserver(resize); observer.observe(element); resize(); resetView();
      const render = () => { if (!alive || !renderer || !visible.current) return; orbit?.update(); features?.update(camera); renderer.render(scene, camera); frame = requestAnimationFrame(render); };
      pause.current = () => cancelAnimationFrame(frame);
      animate.current = () => { cancelAnimationFrame(frame); render(); };
      animate.current();
      setReady(true);
    })().catch(e => { if (alive) { setError(e instanceof Error ? e.message : '预览加载失败'); setStatus(''); } else { features?.dispose(); source?.dispose(); disposeScene(scene); } });
    return () => { alive = false; downloadRequest.current = null; navigation.current = null; animate.current = () => {}; pause.current = () => {}; cancelAnimationFrame(frame); observer?.disconnect(); orbit?.dispose(); features?.dispose(); source?.dispose(); disposeScene(scene); renderer?.dispose(); renderer?.domElement.remove(); toggle.current = () => {}; reset.current = () => {}; };
  }, [id]);
  async function download(format: 'stl' | '3mf') {
    if (downloadRequest.current || !ready) return;
    const request = Symbol(); downloadRequest.current = request;
    const track = controls.find(c => c.key === 'track')?.enabled ?? true;
    setDownloading(format); setError('');
    try {
      const result = await window.huanApp.terrain.exportModel({ id, format, track });
      if (downloadRequest.current !== request) return;
      if (!result.ok) throw new Error(result.message);
      const content = new Uint8Array(result.content).buffer;
      const url = URL.createObjectURL(new Blob([content], { type: 'application/octet-stream' }));
      const link = document.createElement('a'); link.href = url; link.download = `${id}${track ? '' : '-无路径'}.${format}`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) { if (downloadRequest.current === request) setError(e instanceof Error ? e.message : '下载失败'); }
    finally { if (downloadRequest.current === request) { downloadRequest.current = null; setDownloading(null); } }
  }
  return <div className="terrain-native-viewer" data-job={id}>
    <div className="terrain-viewer-actions">
      <div className="terrain-navigation-modes" role="group" aria-label="模型拖动方式">
        <Button disabled={!ready} aria-pressed={dragMode === 'rotate'} onClick={() => setDragMode('rotate')}>旋转</Button>
        <Button disabled={!ready} aria-pressed={dragMode === 'pan'} onClick={() => setDragMode('pan')}>平移</Button>
      </div>
      <Button disabled={!ready} onClick={() => reset.current()}>重置视角</Button><Button disabled={!ready || !!downloading || linkedFormat === '3mf'} onClick={() => void download('stl')}>{downloading === 'stl' ? '正在导出…' : '下载 STL'}</Button><Button disabled={!ready || !!downloading || linkedFormat === 'stl'} onClick={() => void download('3mf')}>{downloading === '3mf' ? '正在导出…' : '下载 3MF'}</Button>
    </div>
    <div className="terrain-feature-controls" aria-label="预览图层">{controls.map(c => <span className="terrain-feature-tag" key={c.key} tabIndex={c.reason ? 0 : undefined}>
      <Button disabled={!c.available || !!downloading} aria-pressed={c.enabled} title={c.reason} onClick={() => toggle.current(c.key)}>{featureNames[c.key]}{c.reason ? '（失败）' : ''}</Button>
      {c.reason ? <span className="terrain-feature-popover">{c.reason}<p>重试会重跑整单，复用 DEM 缓存，需要几分钟。</p><Button disabled={retrying} onClick={onRetry}>重试</Button></span> : null}
    </span>)}</div>
    <div className="terrain-legend" aria-label="地表类别图例">{legend.filter(p => {
      const key: Record<number, string> = { 1: 'rivers', 2: 'forest', 3: 'snow', 4: 'track', 5: 'grass', 6: 'houses', 7: 'houses', 8: 'elevation_scale' };
      return !key[p.id] || !controls.length || controls.some(c => c.key === key[p.id] && c.enabled);
    }).map(p => <span key={p.id}><i style={{ background: p.hex }} />{p.name.split(' / ').at(-1)}</span>)}</div>
    <p role={error ? 'alert' : 'status'}>{error || status}</p>
    <p>左键拖动{dragMode === 'pan' ? '平移' : '旋转'} · 右键拖动平移 · 滚轮围绕鼠标缩放 · 聚焦模型后方向键平移</p>
    <div className="terrain-canvas-host" data-drag-mode={dragMode} ref={host} />
  </div>;
}
