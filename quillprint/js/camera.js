// Live camera with permission handling.
const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IN_APP = /FBAN|FBAV|Instagram|Line\/|MicroMessenger|Snapchat|TikTok|musical_ly|; wv\)/.test(navigator.userAgent);

/** Plain-language explanation of a getUserMedia failure. */
export function explain(error) {
  if (!window.isSecureContext) {
    return ['The camera needs HTTPS', 'Open this page with an address starting https://. GitHub Pages addresses already do.'];
  }
  if (IN_APP) {
    return ['This in-app browser blocks the camera', `Use the app’s menu to open this page in ${IOS ? 'Safari' : 'Chrome'}, then try again.`];
  }
  switch (error?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return ['Camera access is turned off', IOS
        ? 'In Safari tap the page menu in the address bar, then Website Settings, then Camera, then Allow. In other browsers open Settings, find the browser, and switch Camera on. Reload afterwards.'
        : 'Tap the icon to the left of the address, then Permissions, then Camera, then Allow. If it isn’t listed, allow Camera for your browser in Android Settings. Reload afterwards.'];
    case 'NotFoundError':
    case 'OverconstrainedError':
      return ['No camera found', 'You can use a photo you already have.'];
    case 'NotReadableError':
    case 'AbortError':
      return ['The camera is busy', 'Close other apps that are using the camera, then try again.'];
    default:
      return ['The camera didn’t start', 'Try again, or use your phone’s camera app with the button below.'];
  }
}

export class Camera {
  constructor(video) {
    this.video = video;
    this.stream = null;
    this.attempt = 0;
  }

  async start() {
    this.stop();
    const attempt = this.attempt;
    if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('Unavailable', 'NotSupportedError');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } },
    });
    // The permission prompt can outlast the screen that asked for it.
    if (attempt !== this.attempt) {
      stream.getTracks().forEach((track) => track.stop());
      return false;
    }
    this.stream = stream;
    this.video.srcObject = stream;
    await this.video.play();
    return attempt === this.attempt;
  }

  stop() {
    this.attempt++;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  get hasTorch() {
    return !!this.stream?.getVideoTracks()[0].getCapabilities?.().torch;
  }

  async setTorch(on) {
    await this.stream?.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] });
  }

  /** Capture what is visible; also returns the guide box as fractions of it. */
  capture(guide) {
    const { video } = this;
    if (!video.videoWidth || video.readyState < 2) return null;
    const view = video.getBoundingClientRect();
    const scale = Math.max(view.width / video.videoWidth, view.height / video.videoHeight);
    const w = view.width / scale;
    const h = view.height / scale;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w);
    canvas.height = Math.round(h);
    canvas.getContext('2d').drawImage(video, (video.videoWidth - w) / 2, (video.videoHeight - h) / 2, w, h, 0, 0, canvas.width, canvas.height);
    const g = guide.getBoundingClientRect();
    const box = [(g.left - view.left) / view.width, (g.top - view.top) / view.height, (g.right - view.left) / view.width, (g.bottom - view.top) / view.height];
    return { canvas, box };
  }
}
