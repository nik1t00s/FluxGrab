export interface Format {
  format_id: string;
  label: string;
  has_video: boolean;
  has_audio: boolean;
  ext: string;
  resolution: string;
  filesize_text: string;
  format_note: string;
}
export interface VideoInfo {
  id: string;
  title: string;
  duration_text: string;
  webpage_url: string;
  thumbnail_url: string | null;
  preview: string | null;
  extractor: string;
  provider?: "generic" | "mts";
  video_tracks?: number | null;
  audio_tracks?: number | null;
  sources_count?: number | null;
  formats: Format[];
}
export interface Job {
  id: string;
  url: string;
  title: string;
  mode: "video" | "audio" | "record";
  format_id: string | null;
  format_label: string;
  needs_ffmpeg: boolean;
  save_dir: string;
  status: "queued" | "running" | "success" | "error" | "cancelled";
  progress: number;
  phase: string;
  details: string;
  error: string;
  output: string | null;
  outputs?: string[];
  provider?: "generic" | "mts";
  video_tracks?: number | null;
  audio_tracks?: number | null;
  sources_count?: number | null;
  size: number;
}
export interface Snapshot {
  revision: number;
  jobs: Job[];
  queue_status: "idle" | "running" | "stopping" | "completed" | "stopped";
  fetch: {
    status: "idle" | "loading" | "ready" | "error" | "cancelled";
    url: string;
    error: string;
  };
  info: VideoInfo | null;
  history: string[];
  warning: string;
}
export interface Preferences {
  output: string;
  theme: "light" | "dark";
}
export interface Bootstrap {
  preferences: Preferences;
  snapshot: Snapshot;
  health: {
    ffmpeg: boolean;
    ffprobe: boolean;
    js_runtime: string[];
    ejs: boolean;
    yt_dlp: string;
    bundled: boolean;
  };
}
export interface Api {
  bootstrap(): Promise<Bootstrap>;
  preferences(patch: Partial<Preferences>): Promise<Bootstrap>;
  clipboard(): Promise<string>;
  pickOutput(): Promise<string | null>;
  fetch(url: string): Promise<Snapshot>;
  cancelFetch(): Promise<boolean>;
  add(params: {
    info_id: string;
    mode: "video" | "audio" | "record";
    format_id: string | null;
  }): Promise<Snapshot>;
  start(): Promise<Snapshot>;
  cancel(): Promise<Snapshot>;
  remove(id: string): Promise<Snapshot>;
  retry(id: string): Promise<Snapshot>;
  clear(): Promise<Snapshot>;
  snapshot(): Promise<Snapshot>;
  transcribe(id: string, index?: number): Promise<boolean>;
  compress(id: string, index?: number): Promise<boolean>;
  reveal(id: string, index?: number): Promise<boolean>;
  openOutput(): Promise<boolean>;
  onState(callback: (snapshot: Snapshot) => void): () => void;
  onError(callback: (error: string) => void): () => void;
}
declare global {
  interface Window {
    fluxgrab?: Api;
  }
}
