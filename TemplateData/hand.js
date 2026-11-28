// 鏡頭 + MediaPipe 手部辨識，結果透過 window.AquaBridge 送進 Unity 的 HandInput
// 送出格式："x,y,size"（x 已左右翻轉成鏡像、y 由上往下 0..1，皆為鏡頭畫面座標）或 "none"
import { FilesetResolver, HandLandmarker } from './mediapipe/vision_bundle.mjs';

const bridge = window.AquaBridge;
const video = document.getElementById('aqua-video');

const WASM_PATH = new URL('./mediapipe/wasm', import.meta.url).href;
const MODEL_LOCAL = new URL('./mediapipe/hand_landmarker.task', import.meta.url).href;
const MODEL_REMOTE = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const TIP = 8;          // 食指指尖
const WRIST = 0;
const MIDDLE_MCP = 9;

let landmarker = null;
let lastVideoTime = -1;
let lastRun = 0;
let interval = 1000 / 30;   // 辨識頻率上限，太慢時自動降到 20 次/秒
let handVisible = false;

function wait(ms) { return new Promise(r => setTimeout(r, ms)); }

async function openCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('no getUserMedia');
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
    audio: false
  });
  video.srcObject = stream;
  try { await video.play(); } catch (e) { }
  for (let i = 0; i < 200 && !(video.videoWidth > 0); i++) await wait(50);
  if (!(video.videoWidth > 0)) throw new Error('video has no frames');
  window.aquaVideoReady = true;
}

async function createLandmarker(vision, modelPath, delegate) {
  return HandLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: modelPath, delegate },
    runningMode: 'VIDEO',
    numHands: 1,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5
  });
}

async function loadLandmarker() {
  const vision = await FilesetResolver.forVisionTasks(WASM_PATH);
  // 先用打包在模板裡的模型，找不到才從 Google 下載；GPU 失敗改用 CPU
  const attempts = [
    [MODEL_LOCAL, 'GPU'], [MODEL_LOCAL, 'CPU'],
    [MODEL_REMOTE, 'GPU'], [MODEL_REMOTE, 'CPU']
  ];
  for (const [path, delegate] of attempts) {
    try {
      const lm = await createLandmarker(vision, path, delegate);
      console.log('[Aqua] hand model loaded:', path === MODEL_LOCAL ? 'local' : 'remote', delegate);
      return lm;
    } catch (e) {
      console.warn('[Aqua] hand model failed:', path, delegate, e);
    }
  }
  throw new Error('hand model unavailable');
}

function loop(now) {
  requestAnimationFrame(loop);
  if (!landmarker || video.readyState < 2) return;
  if (now - lastRun < interval) return;
  if (video.currentTime === lastVideoTime) return;
  lastVideoTime = video.currentTime;
  lastRun = now;

  const t0 = performance.now();
  let result;
  try { result = landmarker.detectForVideo(video, now); } catch (e) { return; }
  const cost = performance.now() - t0;
  // 辨識太花時間就降低頻率，避免畫面卡頓
  interval = cost > 22 ? 1000 / 20 : 1000 / 30;

  if (result && result.landmarks && result.landmarks.length > 0) {
    const lm = result.landmarks[0];
    const tip = lm[TIP];
    const size = Math.hypot(lm[WRIST].x - lm[MIDDLE_MCP].x, lm[WRIST].y - lm[MIDDLE_MCP].y);
    const x = 1 - tip.x;      // 鏡像：觀眾往右，畫面也往右
    bridge.setHand(x.toFixed(4) + ',' + tip.y.toFixed(4) + ',' + size.toFixed(4));
    handVisible = true;
  } else if (handVisible) {
    bridge.setHand('none');
    handVisible = false;
  }
}

async function main() {
  try {
    await openCamera();
  } catch (e) {
    console.warn('[Aqua] camera unavailable, mouse mode', e);
    bridge.setCameraState('denied');
    return;
  }
  bridge.setCameraState('camera');
  try {
    landmarker = await loadLandmarker();
  } catch (e) {
    console.warn('[Aqua] hand tracking unavailable, mouse mode', e);
    bridge.setCameraState('nomodel');
    return;
  }
  bridge.setCameraState('tracking');
  requestAnimationFrame(loop);
}

main();
